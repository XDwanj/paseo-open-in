# Open In

Open Paseo file links and workspaces directly in VS Code or custom host scripts.

## How it works

Open In adds an **Open in** menu to every workspace header and watches workspace file tab navigation. When automatic file link redirection is enabled, clicking a file path link in chat forwards the target file, line range, and workspace context to the daemon host and closes the temporary Paseo file tab.

For VS Code Remote SSH hosts, the built-in smart router scans active `vscode-ipc-*.sock` sockets on the daemon machine, parses any open multi-root `.code-workspace` folder lists, and opens the file inside the matching VS Code window using its matching `remote-cli/code` binary with zero confirmation prompts. Sibling workspaces next to an open multi-root workspace reuse that window without modifying the `.code-workspace` file. When no active VS Code Remote SSH window is found, the plugin falls back to opening a `vscode://vscode-remote/ssh-remote+<host>` URL on the client.

For custom workflows, you can register any executable or script as a preset in **Settings → Plugins → Open In**. The daemon invokes your script and passes a JSON payload on stdin containing the target file path, line numbers, workspace directory, detected VS Code IPC socket, matching `remote-cli/code` path, and fallback URL.

## Setup

- Requires Paseo `>=0.22.4`.
- Built-in VS Code IPC routing works on Linux daemon hosts running VS Code Remote SSH; fallback `vscode://` URLs work across desktop platforms.
- Configure your optional SSH host alias, custom script presets, and auto-redirect toggles in **Settings → Plugins → Open In**.
- Use the **Open in** workspace header menu or keyboard shortcuts (`Mod+Shift+O` to open, `Mod+Alt+O` to toggle auto-redirect).

## Capabilities and limits

- **Settings**: `autoRedirectFileClicks`, `closeRedirectedTab`, `defaultPresetId`, `sshHostAlias`, and custom `presets` (host-scoped).
- **Host access**: Reads `/run/user/<uid>/vscode-ipc-*.sock`, `/proc/<pid>` metadata for active VS Code processes belonging to the current user, and `.code-workspace` files to map multi-root folders. Executes `remote-cli/code` or user-configured scripts locally on the daemon host.
- **No data leaves your machine**: All routing happens between your Paseo client and your own Paseo daemon.
