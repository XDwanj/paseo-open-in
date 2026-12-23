import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const WINDOW_CACHE_TTL_MS = 10_000;
const ALIAS_CACHE_TTL_MS = 60_000;

let cachedWindows: { expiresAt: number; windows: ActiveVsCodeWindow[] } | null = null;
let cachedSshAlias: { expiresAt: number; alias: string | null } | null = null;

export interface VsCodeIpcOpenPayload {
  type: "open";
  fileURIs: string[];
  folderURIs: string[];
  gotoLineMode?: boolean;
  forceReuseWindow?: boolean;
  forceNewWindow?: boolean;
}

export interface ActiveVsCodeWindow {
  socketPath: string;
  remoteCliPath: string | null;
  cwd: string;
  workspaceFile: string | null;
  folders: string[];
  source: "extensionHost" | "process";
  mtimeMs: number;
}

export interface WindowMatchResult {
  window: ActiveVsCodeWindow;
  reason: "exact_folder" | "sibling_workspace" | "single_window" | "fallback_window";
  matchedFolder: string | null;
}

/**
 * Strip single-line comments, block comments, and trailing commas from JSONC
 * while preserving strings verbatim.
 */
export function stripJsonc(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < text.length && text[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out.replace(/,\s*([}\]])/g, "$1");
}

export function normalizePosixPath(p: string): string {
  const normalized = path.posix.normalize(p);
  if (normalized.length > 1 && normalized.endsWith("/")) {
    return normalized.slice(0, -1);
  }
  return normalized;
}

export function isPathInside(targetPath: string, containerDir: string): boolean {
  const target = normalizePosixPath(targetPath);
  const container = normalizePosixPath(containerDir);
  if (container === "/") return target.startsWith("/");
  return target === container || target.startsWith(`${container}/`);
}

export async function parseWorkspaceFileFolders(workspaceFile: string): Promise<string[]> {
  try {
    const raw = await fs.readFile(workspaceFile, "utf8");
    const parsed = JSON.parse(stripJsonc(raw)) as { folders?: Array<{ path?: unknown }> };
    if (!Array.isArray(parsed.folders)) return [];
    const baseDir = path.dirname(workspaceFile);
    const seen = new Set<string>();
    const folders: string[] = [];
    for (const entry of parsed.folders) {
      if (!entry || typeof entry.path !== "string" || !entry.path.trim()) continue;
      const resolved = normalizePosixPath(path.resolve(baseDir, entry.path));
      if (!seen.has(resolved)) {
        seen.add(resolved);
        folders.push(resolved);
      }
    }
    return folders;
  } catch {
    return [];
  }
}

export async function findWorkspaceFileInDir(dirPath: string): Promise<string | null> {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    const candidates = entries
      .filter((e) => (e.isFile() || e.isSymbolicLink()) && e.name.endsWith(".code-workspace"))
      .map((e) => e.name)
      .sort();
    if (candidates.length === 0) return null;
    return normalizePosixPath(path.join(dirPath, candidates[0]));
  } catch {
    return null;
  }
}

export async function isUnixSocketLive(socketPath: string, timeoutMs = 250): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    const socket = net.createConnection({ path: socketPath });
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

export function extractRemoteCliFromCmdline(cmdline: string): string | null {
  // Match .../cli/servers/<name>/server/node or .../.vscode-server/bin/<commit>/node
  const serverNodeMatch = cmdline.match(/(\/[^\s\0]+\/server)\/node(?:\s|$|\0)/);
  if (serverNodeMatch) {
    return path.join(serverNodeMatch[1], "bin", "remote-cli", "code");
  }
  const binNodeMatch = cmdline.match(/(\/[^\s\0]+\/\.vscode-server\/bin\/[^/\s\0]+)\/node(?:\s|$|\0)/);
  if (binNodeMatch) {
    return path.join(binNodeMatch[1], "bin", "remote-cli", "code");
  }
  return null;
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.access(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function findLatestRemoteCli(homeDir = os.homedir()): Promise<string | null> {
  const candidates: Array<{ filePath: string; mtimeMs: number }> = [];
  const searchRoots = [
    path.join(homeDir, ".vscode-server", "cli", "servers"),
    path.join(homeDir, ".vscode-server", "bin"),
  ];

  for (const root of searchRoots) {
    let entries;
    try {
      entries = await fs.readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.endsWith(".staging")) continue;
      const candidate = root.endsWith("servers")
        ? path.join(root, entry.name, "server", "bin", "remote-cli", "code")
        : path.join(root, entry.name, "bin", "remote-cli", "code");
      try {
        const stat = await fs.stat(candidate);
        if (stat.isFile()) {
          candidates.push({ filePath: candidate, mtimeMs: stat.mtimeMs });
        }
      } catch {
        // Ignore missing candidate
      }
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0]?.filePath ?? null;
}

interface ProcSocketInfo {
  socketPath: string;
  cwd: string;
  cmdline: string;
  remoteCliPath: string | null;
  isExtensionHost: boolean;
}

async function scanProcForSockets(liveSocketSet: Set<string>): Promise<Map<string, ProcSocketInfo>> {
  const bestBySocket = new Map<string, ProcSocketInfo>();
  if (liveSocketSet.size === 0) return bestBySocket;

  let pids: string[];
  try {
    pids = (await fs.readdir("/proc")).filter((name) => /^\d+$/.test(name));
  } catch {
    return bestBySocket;
  }

  await Promise.all(
    pids.map(async (pid) => {
      try {
        const envBuf = await fs.readFile(`/proc/${pid}/environ`);
        const envText = envBuf.toString("utf8");
        if (!envText.includes("VSCODE_IPC_HOOK_CLI=")) return;

        let hook = "";
        for (const pair of envText.split("\0")) {
          if (pair.startsWith("VSCODE_IPC_HOOK_CLI=")) {
            hook = pair.slice("VSCODE_IPC_HOOK_CLI=".length);
            break;
          }
        }
        if (!hook || !liveSocketSet.has(hook)) return;

        const [cmdBuf, cwd] = await Promise.all([
          fs.readFile(`/proc/${pid}/cmdline`),
          fs.readlink(`/proc/${pid}/cwd`),
        ]);
        const cmdline = cmdBuf.toString("utf8").replace(/\0+/g, " ").trim();
        const isExtensionHost =
          cmdline.includes("extensionHost") ||
          cmdline.includes("bootstrap-fork") ||
          (cmdline.includes(".vscode-server") &&
            cmdline.includes("/server/node") &&
            !cmdline.includes("shellIntegration"));
        const remoteCliPath = extractRemoteCliFromCmdline(cmdline);

        const prev = bestBySocket.get(hook);
        const homeDir = normalizePosixPath(os.homedir());
        const normalizedCwd = normalizePosixPath(cwd);
        const currentScore =
          (isExtensionHost ? 100 : 0) +
          (remoteCliPath ? 20 : 0) +
          (normalizedCwd !== homeDir && normalizedCwd !== "/" ? 10 : 0);
        const prevScore = prev
          ? (prev.isExtensionHost ? 100 : 0) +
            (prev.remoteCliPath ? 20 : 0) +
            (prev.cwd !== homeDir && prev.cwd !== "/" ? 10 : 0)
          : -1;

        if (currentScore > prevScore) {
          bestBySocket.set(hook, {
            socketPath: hook,
            cwd: normalizedCwd,
            cmdline,
            remoteCliPath,
            isExtensionHost,
          });
        }
      } catch {
        // Process exited or belongs to another user
      }
    }),
  );

  return bestBySocket;
}

export function invalidateWindowCache(): void {
  cachedWindows = null;
}

export async function discoverActiveVsCodeWindows(options?: {
  bypassCache?: boolean;
}): Promise<ActiveVsCodeWindow[]> {
  const now = Date.now();
  if (!options?.bypassCache && cachedWindows && now < cachedWindows.expiresAt) {
    // Fast-path: verify cached sockets are still accepting connections (<1ms)
    const checks = await Promise.all(
      cachedWindows.windows.map(async (win) => ({
        win,
        live: await isUnixSocketLive(win.socketPath, 150),
      })),
    );
    const alive = checks.filter((c) => c.live).map((c) => c.win);
    if (alive.length > 0) {
      cachedWindows = { expiresAt: now + WINDOW_CACHE_TTL_MS, windows: alive };
      return alive;
    }
    cachedWindows = null;
  }

  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (uid === null) return [];

  const runtimeDir = process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
  let entries: string[];
  try {
    entries = (await fs.readdir(runtimeDir)).filter(
      (name) => name.startsWith("vscode-ipc-") && name.endsWith(".sock"),
    );
  } catch {
    return [];
  }

  const statList = (
    await Promise.all(
      entries.map(async (name) => {
        const socketPath = path.join(runtimeDir, name);
        try {
          const stat = await fs.stat(socketPath);
          return { socketPath, mtimeMs: stat.mtimeMs };
        } catch {
          return null;
        }
      }),
    )
  ).filter((item): item is { socketPath: string; mtimeMs: number } => item !== null);

  // Check newest sockets first (cap at 40 to keep latency minimal)
  statList.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const candidates = statList.slice(0, 40);

  const liveChecks = await Promise.all(
    candidates.map(async (item) => ({
      ...item,
      live: await isUnixSocketLive(item.socketPath),
    })),
  );
  const liveSockets = liveChecks.filter((item) => item.live);
  if (liveSockets.length === 0) return [];

  const liveSocketSet = new Set(liveSockets.map((item) => item.socketPath));
  const [procInfoMap, fallbackCli] = await Promise.all([
    scanProcForSockets(liveSocketSet),
    findLatestRemoteCli(),
  ]);

  const windows: ActiveVsCodeWindow[] = [];
  for (const item of liveSockets) {
    const info = procInfoMap.get(item.socketPath);
    if (!info) continue;

    const workspaceFile = await findWorkspaceFileInDir(info.cwd);
    const workspaceFolders = workspaceFile ? await parseWorkspaceFileFolders(workspaceFile) : [];
    const folders = workspaceFolders.length > 0 ? workspaceFolders : [info.cwd];

    let remoteCliPath = info.remoteCliPath;
    if (remoteCliPath && !(await fileExists(remoteCliPath))) {
      remoteCliPath = null;
    }
    if (!remoteCliPath) {
      remoteCliPath = fallbackCli;
    }

    windows.push({
      socketPath: item.socketPath,
      remoteCliPath,
      cwd: info.cwd,
      workspaceFile,
      folders,
      source: info.isExtensionHost ? "extensionHost" : "process",
      mtimeMs: item.mtimeMs,
    });
  }

  // Prefer extensionHost windows over terminal-only sockets, then newest mtime
  windows.sort((a, b) => {
    if (a.source !== b.source) {
      return a.source === "extensionHost" ? -1 : 1;
    }
    return b.mtimeMs - a.mtimeMs;
  });

  if (windows.length > 0) {
    cachedWindows = { expiresAt: Date.now() + WINDOW_CACHE_TTL_MS, windows };
  }
  return windows;
}

/**
 * Send an "open" request directly to the VS Code Remote IPC Unix socket over HTTP,
 * avoiding the ~500-1000ms cold-start cost of spawning `remote-cli/code` (Node.js).
 */
export async function sendVsCodeIpcOpen(
  socketPath: string,
  payload: VsCodeIpcOpenPayload,
  timeoutMs = 5_000,
): Promise<void> {
  const body = JSON.stringify(payload);
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve();
    };

    const req = http.request(
      {
        socketPath,
        path: "/",
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "content-length": Buffer.byteLength(body),
        },
        timeout: timeoutMs,
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("error", (err) => finish(err));
        res.on("end", () => {
          if (res.statusCode === 200) {
            finish();
          } else {
            finish(new Error(`VS Code IPC HTTP ${res.statusCode ?? "unknown"}: ${data}`));
          }
        });
      },
    );

    req.on("timeout", () => {
      req.destroy(new Error(`VS Code IPC request timed out after ${timeoutMs}ms`));
    });
    req.on("error", (err) => finish(err));
    req.end(body);
  });
}

export function buildVsCodeIpcOpenPayload(options: {
  action: "open_file" | "open_workspace";
  workspaceDir: string;
  filePath?: string;
  lineStart?: number;
  match: WindowMatchResult;
}): VsCodeIpcOpenPayload {
  const { action, workspaceDir, filePath, lineStart, match } = options;

  if (action === "open_file" && filePath) {
    const fileUri = pathToFileURL(normalizePosixPath(filePath)).href;
    const targetUri = lineStart && lineStart > 0 ? `${fileUri}:${lineStart}` : fileUri;
    return {
      type: "open",
      fileURIs: [targetUri],
      folderURIs: [],
      gotoLineMode: Boolean(lineStart && lineStart > 0),
      forceReuseWindow: true,
      forceNewWindow: false,
    };
  }

  if (
    match.window.workspaceFile &&
    (match.reason === "exact_folder" || match.reason === "sibling_workspace")
  ) {
    return {
      type: "open",
      fileURIs: [pathToFileURL(normalizePosixPath(match.window.workspaceFile)).href],
      folderURIs: [],
      gotoLineMode: false,
      forceReuseWindow: true,
      forceNewWindow: false,
    };
  }

  if (match.reason === "exact_folder") {
    return {
      type: "open",
      fileURIs: [],
      folderURIs: [pathToFileURL(normalizePosixPath(match.window.cwd)).href],
      gotoLineMode: false,
      forceReuseWindow: true,
      forceNewWindow: false,
    };
  }

  return {
    type: "open",
    fileURIs: [],
    folderURIs: [pathToFileURL(normalizePosixPath(workspaceDir)).href],
    gotoLineMode: false,
    forceReuseWindow: false,
    forceNewWindow: true,
  };
}

/**
 * Select the best active VS Code window for a target path without creating
 * redundant windows or mutating any .code-workspace file.
 */
export function selectWindowForTarget(
  windows: readonly ActiveVsCodeWindow[],
  targetPath: string,
  workspaceDir: string,
): WindowMatchResult | null {
  if (windows.length === 0) return null;

  const normTarget = normalizePosixPath(targetPath);
  const normWorkspace = normalizePosixPath(workspaceDir);

  // 1. Exact folder containment match (longest folder prefix wins; prefer extensionHost)
  let bestExact: {
    window: ActiveVsCodeWindow;
    folder: string;
    score: number;
  } | null = null;

  for (const win of windows) {
    for (const folder of win.folders) {
      const normFolder = normalizePosixPath(folder);
      const isTooBroad =
        (normFolder === "/" || normFolder === normalizePosixPath(os.homedir())) &&
        normWorkspace !== normFolder;
      if (isTooBroad) continue;
      if (isPathInside(normTarget, normFolder) || isPathInside(normWorkspace, normFolder)) {
        const score =
          normFolder.length * 10 +
          (win.source === "extensionHost" ? 1000 : 0) +
          (win.workspaceFile ? 50 : 0);
        if (!bestExact || score > bestExact.score) {
          bestExact = { window: win, folder: normFolder, score };
        }
      }
    }
  }

  if (bestExact) {
    return {
      window: bestExact.window,
      reason: "exact_folder",
      matchedFolder: bestExact.folder,
    };
  }

  // 2. Sibling workspace under the same parent directory as an open multi-root .code-workspace
  // (e.g. an unmounted worktree sibling beside `master/`). Reuse the multi-root window without editing it.
  const targetParent = normalizePosixPath(path.posix.dirname(normWorkspace));
  const siblingCandidates = windows.filter((win) => {
    if (!win.workspaceFile) return false;
    const winParent = normalizePosixPath(path.posix.dirname(win.cwd));
    if (winParent === targetParent && winParent !== "/") return true;
    return win.folders.some((folder) => {
      const folderParent = normalizePosixPath(path.posix.dirname(folder));
      return folderParent === targetParent && folderParent !== "/";
    });
  });

  if (siblingCandidates.length > 0) {
    return {
      window: siblingCandidates[0],
      reason: "sibling_workspace",
      matchedFolder: null,
    };
  }

  // 3. If only one extensionHost window is active, reuse it for file opens
  const extHostWindows = windows.filter((w) => w.source === "extensionHost");
  if (extHostWindows.length === 1) {
    return {
      window: extHostWindows[0],
      reason: "single_window",
      matchedFolder: null,
    };
  }

  return {
    window: windows[0],
    reason: "fallback_window",
    matchedFolder: null,
  };
}

/**
 * Find the most recently used `ssh-remote+<host>` alias from VS Code Server logs
 * so fallback `vscode://` URLs work out of the box even when `sshHostAlias` is empty.
 */
export async function detectRecentSshRemoteAlias(homeDir = os.homedir()): Promise<string | null> {
  const now = Date.now();
  if (homeDir === os.homedir() && cachedSshAlias && now < cachedSshAlias.expiresAt) {
    return cachedSshAlias.alias;
  }

  const logsRoot = path.join(homeDir, ".vscode-server", "data", "logs");
  let sessionDirs: string[];
  try {
    sessionDirs = (await fs.readdir(logsRoot)).sort().reverse().slice(0, 6);
  } catch {
    return null;
  }

  for (const session of sessionDirs) {
    const sessionPath = path.join(logsRoot, session);
    let entries;
    try {
      entries = await fs.readdir(sessionPath, { withFileTypes: true });
    } catch {
      continue;
    }
    const extHostDirs = entries
      .filter((e) => e.isDirectory() && e.name.startsWith("exthost"))
      .map((e) => e.name)
      .sort()
      .reverse();

    for (const eh of extHostDirs) {
      const logFile = path.join(sessionPath, eh, "remoteexthost.log");
      try {
        const content = await fs.readFile(logFile, "utf8");
        const matches = [...content.matchAll(/ssh-remote\+([A-Za-z0-9._:@-]+)/g)];
        if (matches.length > 0) {
          const alias = matches[matches.length - 1][1];
          if (alias) {
            if (homeDir === os.homedir()) {
              cachedSshAlias = { expiresAt: now + ALIAS_CACHE_TTL_MS, alias };
            }
            return alias;
          }
        }
      } catch {
        // Ignore unreadable or missing log
      }
    }
  }

  if (homeDir === os.homedir()) {
    cachedSshAlias = { expiresAt: now + ALIAS_CACHE_TTL_MS, alias: null };
  }
  return null;
}

/**
 * Search for a sibling directory's `.code-workspace` file that references `workspaceDir`
 * (or sits in a sibling `master/` directory), without modifying any file.
 */
export async function findSiblingWorkspaceFile(workspaceDir: string): Promise<string | null> {
  const normWs = normalizePosixPath(workspaceDir);
  const direct = await findWorkspaceFileInDir(normWs);
  if (direct) return direct;

  const parentDir = normalizePosixPath(path.posix.dirname(normWs));
  if (!parentDir || parentDir === "/" || parentDir === normWs) return null;

  let siblings;
  try {
    siblings = await fs.readdir(parentDir, { withFileTypes: true });
  } catch {
    return null;
  }

  let masterFallback: string | null = null;
  for (const entry of siblings) {
    if (!entry.isDirectory()) continue;
    const siblingDir = path.posix.join(parentDir, entry.name);
    const wsFile = await findWorkspaceFileInDir(siblingDir);
    if (!wsFile) continue;
    const folders = await parseWorkspaceFileFolders(wsFile);
    if (folders.some((f) => isPathInside(normWs, f))) {
      return wsFile;
    }
    if (entry.name === "master" || entry.name === "main") {
      masterFallback = wsFile;
    }
  }

  return masterFallback;
}

/**
 * Build a `vscode://vscode-remote/ssh-remote+<host><path>` URL for client-side fallback
 * when no active VS Code Remote SSH window is running on this host.
 */
export function buildVsCodeRemoteFallbackUrl(options: {
  sshHostAlias: string;
  action: "open_file" | "open_workspace";
  workspaceDir: string;
  filePath?: string;
  lineStart?: number;
  workspaceFile?: string | null;
}): string {
  const host = options.sshHostAlias.trim() || os.hostname();
  const authority = `ssh-remote+${encodeURIComponent(host)}`;

  if (options.action === "open_file" && options.filePath) {
    const encodedPath = encodeURI(normalizePosixPath(options.filePath));
    const lineSuffix = options.lineStart ? `:${options.lineStart}` : "";
    return `vscode://vscode-remote/${authority}${encodedPath}${lineSuffix}`;
  }

  const target = options.workspaceFile || options.workspaceDir;
  const encodedTarget = encodeURI(normalizePosixPath(target));
  return `vscode://vscode-remote/${authority}${encodedTarget}`;
}
