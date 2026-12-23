import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execCommand, spawnProcess } from "@getpaseo/plugin/server";
import type {
  OpenInSettings,
  OpenPreset,
  OpenTargetInput,
  OpenTargetOutput,
} from "../shared/contracts";
import {
  buildVsCodeIpcOpenPayload,
  buildVsCodeRemoteFallbackUrl,
  detectRecentSshRemoteAlias,
  discoverActiveVsCodeWindows,
  findSiblingWorkspaceFile,
  invalidateWindowCache,
  normalizePosixPath,
  selectWindowForTarget,
  sendVsCodeIpcOpen,
  type ActiveVsCodeWindow,
  type WindowMatchResult,
} from "./vscode-router";

export interface CustomScriptPayload {
  action: "open_file" | "open_workspace";
  presetId: string;
  presetName: string;
  workspaceId?: string;
  workspaceDir: string;
  workspaceName?: string;
  filePath?: string;
  lineStart?: number;
  lineEnd?: number;
  sshHostAlias: string;
  vscodeIpcSocket: string | null;
  vscodeRemoteCli: string | null;
  matchedWindowCwd: string | null;
  matchedWorkspaceFile: string | null;
  matchReason: WindowMatchResult["reason"] | null;
  fallbackUrl: string;
}

export function resolveFilePath(workspaceDir: string, filePath?: string): string | undefined {
  if (!filePath || !filePath.trim()) return undefined;
  const trimmed = filePath.trim();
  if (path.posix.isAbsolute(trimmed)) {
    return normalizePosixPath(trimmed);
  }
  return normalizePosixPath(path.posix.resolve(workspaceDir, trimmed));
}

export function expandTilde(filePath: string): string {
  if (filePath === "~") return os.homedir();
  if (filePath.startsWith("~/")) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

export function pickPreset(settings: OpenInSettings, requestedPresetId?: string): OpenPreset | null {
  const presets = settings.presets;
  if (presets.length === 0) return null;
  if (requestedPresetId) {
    const found = presets.find((p) => p.id === requestedPresetId);
    if (found) return found;
  }
  const def = presets.find((p) => p.id === settings.defaultPresetId);
  return def ?? presets[0];
}

export function buildVsCodeCliArgs(options: {
  action: "open_file" | "open_workspace";
  workspaceDir: string;
  filePath?: string;
  lineStart?: number;
  match: WindowMatchResult;
}): string[] {
  const { action, workspaceDir, filePath, lineStart, match } = options;

  if (action === "open_file" && filePath) {
    if (lineStart && lineStart > 0) {
      return ["-r", "-g", `${filePath}:${lineStart}`];
    }
    return ["-r", filePath];
  }

  // Opening a workspace directory:
  // - If it already belongs to an open .code-workspace window (exact or sibling),
  //   focus that .code-workspace without replacing its multi-root folders!
  if (
    match.window.workspaceFile &&
    (match.reason === "exact_folder" || match.reason === "sibling_workspace")
  ) {
    return ["-r", match.window.workspaceFile];
  }

  // - If the target directory IS the window's cwd, focus it.
  if (match.reason === "exact_folder") {
    return ["-r", match.window.cwd];
  }

  // - Otherwise open the unrelated directory in a new window so we never overwrite
  //   the user's active multi-root workspace window.
  return ["-n", workspaceDir];
}

async function runCustomScript(
  preset: OpenPreset,
  payload: CustomScriptPayload,
): Promise<OpenTargetOutput> {
  const command = expandTilde(preset.command.trim());
  if (!command) {
    return {
      ok: false,
      mode: "error",
      message: `预设「${preset.name}」未配置可执行脚本路径。`,
    };
  }

  const args = preset.args.map((arg) => expandTilde(arg));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(payload.vscodeIpcSocket ? { VSCODE_IPC_HOOK_CLI: payload.vscodeIpcSocket } : {}),
    ...(payload.vscodeRemoteCli ? { PASEO_VSCODE_REMOTE_CLI: payload.vscodeRemoteCli } : {}),
  };

  return new Promise<OpenTargetOutput>((resolve) => {
    const safeCwd = fs.existsSync(payload.workspaceDir) ? payload.workspaceDir : os.homedir();
    const child = spawnProcess(command, args, {
      cwd: safeCwd,
      env,
      stdio: "pipe",
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (result: OpenTargetOutput) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish({
        ok: false,
        mode: "error",
        message: `自定义脚本「${preset.name}」执行超过 15 秒已超时。`,
      });
    }, 15_000);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      finish({
        ok: false,
        mode: "error",
        message: `无法启动自定义脚本「${preset.name}」：${err.message}`,
      });
    });

    child.on("close", (code) => {
      const trimmedOut = stdout.trim();
      if (code !== 0) {
        const detail = stderr.trim() || trimmedOut || `退出码 ${code ?? "unknown"}`;
        finish({
          ok: false,
          mode: "error",
          message: `自定义脚本「${preset.name}」执行失败：${detail}`,
        });
        return;
      }

      // Allow custom scripts to optionally emit JSON on stdout:
      // { "fallbackUrl"?: string, "message"?: string }
      if (trimmedOut.startsWith("{")) {
        try {
          const parsed = JSON.parse(trimmedOut) as {
            fallbackUrl?: unknown;
            message?: unknown;
          };
          if (typeof parsed.fallbackUrl === "string" && parsed.fallbackUrl.trim()) {
            finish({
              ok: true,
              mode: "fallback_url",
              fallbackUrl: parsed.fallbackUrl.trim(),
              message:
                typeof parsed.message === "string" && parsed.message.trim()
                  ? parsed.message.trim()
                  : `正在通过「${preset.name}」返回的链接打开`,
              matchedWindow: payload.matchedWindowCwd ?? undefined,
            });
            return;
          }
          if (typeof parsed.message === "string" && parsed.message.trim()) {
            finish({
              ok: true,
              mode: "script",
              message: parsed.message.trim(),
              matchedWindow: payload.matchedWindowCwd ?? undefined,
            });
            return;
          }
        } catch {
          // Non-JSON stdout is fine; ignore parse error.
        }
      }

      finish({
        ok: true,
        mode: "script",
        message: trimmedOut || `已执行「${preset.name}」`,
        matchedWindow: payload.matchedWindowCwd ?? undefined,
      });
    });

    child.stdin.on("error", () => {
      // Script closed stdin early without reading it; ignore EPIPE.
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

async function runBuiltInVsCode(options: {
  input: OpenTargetInput;
  workspaceDir: string;
  filePath?: string;
  match: WindowMatchResult | null;
  getFallbackUrl: () => Promise<string>;
  focusAppAfterIpc: boolean;
}): Promise<OpenTargetOutput> {
  const { input, workspaceDir, filePath, match, getFallbackUrl, focusAppAfterIpc } = options;

  if (!match) {
    return {
      ok: true,
      mode: "fallback_url",
      fallbackUrl: await getFallbackUrl(),
      message: "未检测到活跃的 VS Code Remote IPC 窗口，改用 vscode:// 链接唤起。",
    };
  }

  const label =
    input.action === "open_file" && filePath
      ? `${path.posix.basename(filePath)}${input.lineStart ? `:${input.lineStart}` : ""}`
      : path.posix.basename(workspaceDir);

  // Fast path: send JSON directly over HTTP-over-Unix-Socket (no Node.js child process spawn)
  const ipcPayload = buildVsCodeIpcOpenPayload({
    action: input.action,
    workspaceDir,
    filePath,
    lineStart: input.lineStart,
    match,
  });

  try {
    await sendVsCodeIpcOpen(match.window.socketPath, ipcPayload);
    return {
      ok: true,
      mode: "ipc",
      message: `已在 VS Code（${path.posix.basename(match.window.cwd)}）中打开 ${label}`,
      matchedWindow: match.window.cwd,
      ...(focusAppAfterIpc ? { fallbackUrl: "vscode://" } : {}),
    };
  } catch (directErr) {
    // Fallback 1: try remote-cli/code in case VS Code changed its internal HTTP protocol
    if (match.window.remoteCliPath) {
      const cliArgs = buildVsCodeCliArgs({
        action: input.action,
        workspaceDir,
        filePath,
        lineStart: input.lineStart,
        match,
      });
      try {
        const safeCwd = fs.existsSync(workspaceDir) ? workspaceDir : os.homedir();
        await execCommand(match.window.remoteCliPath, cliArgs, {
          cwd: safeCwd,
          env: {
            ...process.env,
            VSCODE_IPC_HOOK_CLI: match.window.socketPath,
          },
          timeout: 10_000,
        });
        return {
          ok: true,
          mode: "ipc",
          message: `已在 VS Code（${path.posix.basename(match.window.cwd)}）中打开 ${label}`,
          matchedWindow: match.window.cwd,
          ...(focusAppAfterIpc ? { fallbackUrl: "vscode://" } : {}),
        };
      } catch (cliErr) {
        invalidateWindowCache();
        console.error(
          "[paseo-open-in] direct IPC and remote-cli failed, falling back to vscode:// URL:",
          directErr,
          cliErr,
        );
      }
    } else {
      invalidateWindowCache();
      console.error("[paseo-open-in] direct IPC failed, falling back to vscode:// URL:", directErr);
    }

    return {
      ok: true,
      mode: "fallback_url",
      fallbackUrl: await getFallbackUrl(),
      message: "VS Code IPC 打开失败，改用 vscode:// 链接唤起。",
      matchedWindow: match.window.cwd,
    };
  }
}

export async function executeOpenTarget(
  input: OpenTargetInput,
  settings: OpenInSettings,
  windowsOverride?: readonly ActiveVsCodeWindow[],
): Promise<OpenTargetOutput> {
  const t0 = Date.now();
  const preset = pickPreset(settings, input.presetId);
  if (!preset) {
    return {
      ok: false,
      mode: "error",
      message: "尚未配置任何打开方式预设。",
    };
  }

  const workspaceDir = normalizePosixPath(input.workspaceDir);
  const filePath = resolveFilePath(workspaceDir, input.filePath);
  const routingTarget = filePath ?? workspaceDir;

  const windows = windowsOverride ?? (await discoverActiveVsCodeWindows());
  const match = selectWindowForTarget(windows, routingTarget, workspaceDir);

  let computedFallback: { sshHostAlias: string; fallbackUrl: string } | null = null;
  const resolveFallback = async () => {
    if (computedFallback) return computedFallback;
    let fallbackWorkspaceFile = match?.window.workspaceFile ?? null;
    if (!fallbackWorkspaceFile && input.action === "open_workspace") {
      fallbackWorkspaceFile = await findSiblingWorkspaceFile(workspaceDir);
    }
    const configuredAlias = settings.sshHostAlias.trim();
    const detectedAlias = configuredAlias ? null : await detectRecentSshRemoteAlias();
    const sshHostAlias = configuredAlias || detectedAlias || os.hostname();
    const fallbackUrl = buildVsCodeRemoteFallbackUrl({
      sshHostAlias,
      action: input.action,
      workspaceDir,
      filePath,
      lineStart: input.lineStart,
      workspaceFile: fallbackWorkspaceFile,
    });
    computedFallback = { sshHostAlias, fallbackUrl };
    return computedFallback;
  };

  let result: OpenTargetOutput;
  if (preset.kind === "script") {
    const { sshHostAlias, fallbackUrl } = await resolveFallback();
    const payload: CustomScriptPayload = {
      action: input.action,
      presetId: preset.id,
      presetName: preset.name,
      workspaceId: input.workspaceId,
      workspaceDir,
      workspaceName: input.workspaceName,
      filePath,
      lineStart: input.lineStart,
      lineEnd: input.lineEnd,
      sshHostAlias,
      vscodeIpcSocket: match?.window.socketPath ?? null,
      vscodeRemoteCli: match?.window.remoteCliPath ?? null,
      matchedWindowCwd: match?.window.cwd ?? null,
      matchedWorkspaceFile: match?.window.workspaceFile ?? null,
      matchReason: match?.reason ?? null,
      fallbackUrl,
    };
    result = await runCustomScript(preset, payload);
  } else {
    result = await runBuiltInVsCode({
      input,
      workspaceDir,
      filePath,
      match,
      getFallbackUrl: async () => (await resolveFallback()).fallbackUrl,
      focusAppAfterIpc: settings.focusAppAfterIpc,
    });
  }

  console.log(
    `[paseo-open-in] action=${input.action} preset=${preset.id} mode=${result.mode} ms=${Date.now() - t0} target=${routingTarget}${input.lineStart ? `:${input.lineStart}` : ""} match=${match?.reason ?? "none"}`,
  );
  return result;
}
