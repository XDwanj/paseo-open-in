# paseo-open-in

A Paseo plugin that opens chat file links and workspaces in **VS Code** (with smart multi-root Remote SSH IPC routing) or **custom scripts** — inspired by the "Open in" experience in Codex / ChatGPT desktop clients.

## Features

- **Workspace header `Open in` dropdown menu**:
  - Open the focused file (with line number) or workspace in your active opener.
  - Switch between built-in VS Code smart routing and your custom script presets.
  - One-click toggle for **Auto-open file links**.
- **Automatic file link redirect** (enabled by default):
  - Clicking a file path link in chat opens it in VS Code / your custom script and automatically closes Paseo's temporary file tab so your focus stays on the conversation.
- **Smart multi-root VS Code Remote SSH routing (zero dialogs)**:
  - Probes active `vscode-ipc-*.sock` sockets on the Linux daemon host and matches each window's `cwd` and `.code-workspace` `folders`.
  - Routes files from mounted sub-workspaces (and unmounted sibling workspaces) into the right multi-root VS Code window without creating redundant windows or mutating `.code-workspace`.
  - Falls back to `vscode://vscode-remote/ssh-remote+<alias>...` when no VS Code window is open.
- **Custom script presets**:
  - Add any executable/script in **Settings → Plugins → Open In**.
  - Receives a structured JSON payload on `stdin` so you can run custom pre/post actions before invoking VS Code or another editor.
- **Keyboard shortcuts & Command Center**:
  - `Cmd+Shift+O` / `Ctrl+Shift+O`: Open current file or workspace
  - `Cmd+Alt+O` / `Ctrl+Alt+O`: Toggle auto-open file links

## Installation

```bash
paseo plugin install git:https://github.com/XDwanj/paseo-open-in.git
```

## Custom Script Protocol

When a preset has `kind: "script"`, the daemon executes your command with `cwd` set to the workspace directory, `VSCODE_IPC_HOOK_CLI` and `PASEO_VSCODE_REMOTE_CLI` injected into `env` (when detected), and writes JSON to `stdin`:

```json
{
  "action": "open_file",
  "presetId": "my-script",
  "presetName": "My Script",
  "workspaceId": "ws_...",
  "workspaceDir": "/path/to/workspace",
  "workspaceName": "my-workspace",
  "filePath": "/path/to/workspace/src/main.go",
  "lineStart": 42,
  "lineEnd": 50,
  "sshHostAlias": "my-dev-box",
  "vscodeIpcSocket": "/run/user/1000/vscode-ipc-xxx.sock",
  "vscodeRemoteCli": "/home/user/.vscode-server/.../bin/remote-cli/code",
  "matchedWindowCwd": "/path/to/master",
  "matchedWorkspaceFile": "/path/to/master/master.code-workspace",
  "matchReason": "exact_folder",
  "fallbackUrl": "vscode://vscode-remote/ssh-remote+my-dev-box/path/to/workspace/src/main.go:42"
}
```

Optionally print a JSON object to `stdout` to return a custom message or instruct the Paseo client to open a URL:

```json
{ "message": "Opened in custom editor" }
```

or:

```json
{ "fallbackUrl": "vscode://vscode-remote/ssh-remote+my-dev-box/path/to/file.go:42" }
```

See [examples/custom-opener.py](examples/custom-opener.py) for a complete example.

## Development

```bash
npm install
npm run typecheck
npm test
```

## License

MIT
