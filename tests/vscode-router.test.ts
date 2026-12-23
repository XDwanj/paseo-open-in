import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildVsCodeIpcOpenPayload,
  buildVsCodeRemoteFallbackUrl,
  extractRemoteCliFromCmdline,
  parseWorkspaceFileFolders,
  selectWindowForTarget,
  stripJsonc,
  type ActiveVsCodeWindow,
} from "../server/vscode-router";
import {
  buildVsCodeCliArgs,
  executeOpenTarget,
  resolveFilePath,
} from "../server/opener";
import { openInSettingsSchema } from "../shared/contracts";

test("stripJsonc strips comments and trailing commas while preserving strings", () => {
  const input = `{
    // line comment with https://example.com
    "folders": [
      { "path": "./", }, /* block comment */
      { "path": "../feat_wj_coupon_card", },
    ],
  }`;
  const parsed = JSON.parse(stripJsonc(input)) as { folders: Array<{ path: string }> };
  assert.deepEqual(
    parsed.folders.map((f) => f.path),
    ["./", "../feat_wj_coupon_card"],
  );
});

test("parseWorkspaceFileFolders resolves relative multi-root workspace paths", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "paseo-open-in-test-"));
  try {
    const masterDir = path.join(tmpRoot, "master");
    await fs.mkdir(masterDir, { recursive: true });
    const wsFile = path.join(masterDir, "master.code-workspace");
    await fs.writeFile(
      wsFile,
      `{
        // Multi-root workspace
        "folders": [
          { "path": "./", },
          { "path": "../feat_wj_coupon_card", },
          { "path": "../feat_jack_grpc_trace" }
        ]
      }`,
      "utf8",
    );

    const folders = await parseWorkspaceFileFolders(wsFile);
    assert.deepEqual(folders, [
      masterDir,
      path.join(tmpRoot, "feat_wj_coupon_card"),
      path.join(tmpRoot, "feat_jack_grpc_trace"),
    ]);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("selectWindowForTarget routes multi-root folders, siblings, and other projects accurately", () => {
  const masterWindow: ActiveVsCodeWindow = {
    socketPath: "/run/user/1000/vscode-ipc-master.sock",
    remoteCliPath: "/home/u/.vscode-server/cli/servers/Stable-abc/server/bin/remote-cli/code",
    cwd: "/work/backend/master",
    workspaceFile: "/work/backend/master/master.code-workspace",
    folders: [
      "/work/backend/master",
      "/work/backend/feat_wj_coupon_card",
      "/work/backend/fix_wj_ad_play_state",
    ],
    source: "extensionHost",
    mtimeMs: 1000,
  };

  const dotfilesWindow: ActiveVsCodeWindow = {
    socketPath: "/run/user/1000/vscode-ipc-dotfiles.sock",
    remoteCliPath: "/home/u/.vscode-server/cli/servers/Stable-abc/server/bin/remote-cli/code",
    cwd: "/home/u/dotfiles",
    workspaceFile: null,
    folders: ["/home/u/dotfiles"],
    source: "extensionHost",
    mtimeMs: 2000, // newer than masterWindow, must NOT steal backend files!
  };

  const windows = [dotfilesWindow, masterWindow];

  // 1. Mounted folder inside master.code-workspace -> routes to masterWindow
  const exact = selectWindowForTarget(
    windows,
    "/work/backend/feat_wj_coupon_card/mini-app/service.go",
    "/work/backend/feat_wj_coupon_card",
  );
  assert.equal(exact?.window.socketPath, masterWindow.socketPath);
  assert.equal(exact?.reason, "exact_folder");
  assert.equal(exact?.matchedFolder, "/work/backend/feat_wj_coupon_card");

  // 2. Unmounted sibling workspace beside master -> still reuses masterWindow without modifying workspace file
  const sibling = selectWindowForTarget(
    windows,
    "/work/backend/fix_jack_merchant_sync_consistency/device-admin/device.go",
    "/work/backend/fix_jack_merchant_sync_consistency",
  );
  assert.equal(sibling?.window.socketPath, masterWindow.socketPath);
  assert.equal(sibling?.reason, "sibling_workspace");

  // 3. Dotfiles path -> routes to dotfilesWindow
  const dot = selectWindowForTarget(
    windows,
    "/home/u/dotfiles/install.py",
    "/home/u/dotfiles",
  );
  assert.equal(dot?.window.socketPath, dotfilesWindow.socketPath);
  assert.equal(dot?.reason, "exact_folder");
});

test("buildVsCodeCliArgs preserves multi-root workspace when opening folders and jumps to line for files", () => {
  const masterWindow: ActiveVsCodeWindow = {
    socketPath: "/run/user/1000/vscode-ipc-master.sock",
    remoteCliPath: "/bin/code",
    cwd: "/work/backend/master",
    workspaceFile: "/work/backend/master/master.code-workspace",
    folders: ["/work/backend/master", "/work/backend/feat_wj_coupon_card"],
    source: "extensionHost",
    mtimeMs: 1000,
  };

  // File open uses -r -g with exact absolute path and line
  assert.deepEqual(
    buildVsCodeCliArgs({
      action: "open_file",
      workspaceDir: "/work/backend/feat_wj_coupon_card",
      filePath: "/work/backend/feat_wj_coupon_card/mini-app/a.go",
      lineStart: 42,
      match: {
        window: masterWindow,
        reason: "exact_folder",
        matchedFolder: "/work/backend/feat_wj_coupon_card",
      },
    }),
    ["-r", "-g", "/work/backend/feat_wj_coupon_card/mini-app/a.go:42"],
  );

  // Opening a workspace belonging to master.code-workspace focuses the .code-workspace file, NOT replacing it with a single folder
  assert.deepEqual(
    buildVsCodeCliArgs({
      action: "open_workspace",
      workspaceDir: "/work/backend/feat_wj_coupon_card",
      match: {
        window: masterWindow,
        reason: "exact_folder",
        matchedFolder: "/work/backend/feat_wj_coupon_card",
      },
    }),
    ["-r", "/work/backend/master/master.code-workspace"],
  );

  // Opening an unrelated workspace opens a new window (-n) so master.code-workspace is never overwritten
  assert.deepEqual(
    buildVsCodeCliArgs({
      action: "open_workspace",
      workspaceDir: "/tmp/unrelated-project",
      match: {
        window: masterWindow,
        reason: "single_window",
        matchedFolder: null,
      },
    }),
    ["-n", "/tmp/unrelated-project"],
  );
});

test("extractRemoteCliFromCmdline extracts matching remote-cli/code binary", () => {
  assert.equal(
    extractRemoteCliFromCmdline(
      "/home/u/.vscode-server/cli/servers/Stable-5333c1dd/server/node /home/u/.vscode-server/cli/servers/Stable-5333c1dd/server/out/bootstrap-fork.js",
    ),
    "/home/u/.vscode-server/cli/servers/Stable-5333c1dd/server/bin/remote-cli/code",
  );
  assert.equal(
    extractRemoteCliFromCmdline(
      "/home/u/.vscode-server/bin/88e44fa0/node /home/u/.vscode-server/bin/88e44fa0/out/server-main.js",
    ),
    "/home/u/.vscode-server/bin/88e44fa0/bin/remote-cli/code",
  );
});

test("executeOpenTarget runs custom script with JSON payload on stdin and handles fallbackUrl", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "paseo-open-in-script-"));
  try {
    const scriptPath = path.join(tmpDir, "opener.mjs");
    const capturePath = path.join(tmpDir, "captured.json");
    await fs.writeFile(
      scriptPath,
      `#!/usr/bin/env node
import fs from "node:fs";
const input = fs.readFileSync(0, "utf8");
fs.writeFileSync(${JSON.stringify(capturePath)}, input);
const payload = JSON.parse(input);
process.stdout.write(JSON.stringify({ message: "Custom opened " + payload.filePath }));
`,
      { mode: 0o755 },
    );

    const settings = openInSettingsSchema.parse({
      defaultPresetId: "my-script",
      sshHostAlias: "dadao.xdwanj",
      presets: [
        {
          id: "my-script",
          name: "My Opener",
          kind: "script",
          command: scriptPath,
          args: [],
        },
      ],
    });

    const result = await executeOpenTarget(
      {
        action: "open_file",
        workspaceDir: "/work/backend/feat_wj_coupon_card",
        workspaceName: "feat_wj_coupon_card",
        filePath: "mini-app/main.go",
        lineStart: 88,
      },
      settings,
      [],
    );

    assert.equal(result.ok, true);
    assert.equal(result.mode, "script");
    assert.match(result.message, /\/work\/backend\/feat_wj_coupon_card\/mini-app\/main\.go/);

    const captured = JSON.parse(await fs.readFile(capturePath, "utf8")) as Record<string, unknown>;
    assert.equal(captured.filePath, "/work/backend/feat_wj_coupon_card/mini-app/main.go");
    assert.equal(captured.lineStart, 88);
    assert.equal(captured.sshHostAlias, "dadao.xdwanj");
    assert.equal(
      captured.fallbackUrl,
      "vscode://vscode-remote/ssh-remote+dadao.xdwanj/work/backend/feat_wj_coupon_card/mini-app/main.go:88",
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("selectWindowForTarget never treats home directory as exact_folder for nested projects", () => {
  const homeDir = os.homedir();
  const staleHomeProcess: ActiveVsCodeWindow = {
    socketPath: "/run/user/1000/vscode-ipc-stale.sock",
    remoteCliPath: "/bin/code",
    cwd: homeDir,
    workspaceFile: null,
    folders: [homeDir],
    source: "process",
    mtimeMs: 3000,
  };
  const masterWindow: ActiveVsCodeWindow = {
    socketPath: "/run/user/1000/vscode-ipc-master.sock",
    remoteCliPath: "/bin/code",
    cwd: path.join(homeDir, "Project/backend/master"),
    workspaceFile: path.join(homeDir, "Project/backend/master/master.code-workspace"),
    folders: [path.join(homeDir, "Project/backend/master")],
    source: "extensionHost",
    mtimeMs: 1000,
  };

  const matched = selectWindowForTarget(
    [staleHomeProcess, masterWindow],
    path.join(homeDir, "Project/backend/fix_unmounted/main.go"),
    path.join(homeDir, "Project/backend/fix_unmounted"),
  );
  assert.equal(matched?.window.socketPath, masterWindow.socketPath);
  assert.equal(matched?.reason, "sibling_workspace");
});

test("buildVsCodeIpcOpenPayload constructs direct HTTP IPC payloads accurately", () => {
  const masterWindow: ActiveVsCodeWindow = {
    socketPath: "/run/user/1000/vscode-ipc-master.sock",
    remoteCliPath: "/bin/code",
    cwd: "/work/backend/master",
    workspaceFile: "/work/backend/master/master.code-workspace",
    folders: ["/work/backend/master", "/work/backend/feat_wj_coupon_card"],
    source: "extensionHost",
    mtimeMs: 1000,
  };

  assert.deepEqual(
    buildVsCodeIpcOpenPayload({
      action: "open_file",
      workspaceDir: "/work/backend/feat_wj_coupon_card",
      filePath: "/work/backend/feat_wj_coupon_card/mini-app/a.go",
      lineStart: 42,
      match: {
        window: masterWindow,
        reason: "exact_folder",
        matchedFolder: "/work/backend/feat_wj_coupon_card",
      },
    }),
    {
      type: "open",
      fileURIs: ["file:///work/backend/feat_wj_coupon_card/mini-app/a.go:42"],
      folderURIs: [],
      gotoLineMode: true,
      forceReuseWindow: true,
      forceNewWindow: false,
    },
  );

  assert.deepEqual(
    buildVsCodeIpcOpenPayload({
      action: "open_workspace",
      workspaceDir: "/work/backend/feat_wj_coupon_card",
      match: {
        window: masterWindow,
        reason: "exact_folder",
        matchedFolder: "/work/backend/feat_wj_coupon_card",
      },
    }),
    {
      type: "open",
      fileURIs: ["file:///work/backend/master/master.code-workspace"],
      folderURIs: [],
      gotoLineMode: false,
      forceReuseWindow: true,
      forceNewWindow: false,
    },
  );
});

test("resolveFilePath and buildVsCodeRemoteFallbackUrl handle relative and absolute paths", () => {
  assert.equal(openInSettingsSchema.parse({}).focusAppAfterIpc, true);
  assert.equal(resolveFilePath("/work/ws", "a/b.go"), "/work/ws/a/b.go");
  assert.equal(resolveFilePath("/work/ws", "/abs/c.go"), "/abs/c.go");
  assert.equal(
    buildVsCodeRemoteFallbackUrl({
      sshHostAlias: "dadao.xdwanj",
      action: "open_file",
      workspaceDir: "/work/ws",
      filePath: "/work/ws/a/b.go",
      lineStart: 12,
    }),
    "vscode://vscode-remote/ssh-remote+dadao.xdwanj/work/ws/a/b.go:12",
  );
});
