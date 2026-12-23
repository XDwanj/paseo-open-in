# 外部打开（paseo-open-in）

将 Paseo 聊天中的文件路径与工作区直接通过 **VS Code（智能多根 Remote SSH 窗口路由）** 或 **自定义脚本** 打开，提供接近 Codex / ChatGPT 客户端「打开方式」的体验。

## 核心功能

- **工作区右上角「打开」下拉菜单**：
  - 一键打开当前聚焦的文件（带行号）或当前工作区；
  - 切换内置「VS Code（智能多根工作区）」与你添加的自定义脚本预设；
  - 一键开关 **「自动接管文件链接」**；
  - 快速跳转至插件中文设置界面。
- **自动接管聊天路径点击**（默认开启）：
  - 点击聊天中的文件路径链接后，自动交由默认打开方式（VS Code 或自定义脚本）打开，并自动关闭 Paseo 刚弹出的临时文件标签页，视野保持在聊天窗口。
- **智能多根 VS Code Remote SSH 路由（无确认弹窗）**：
  - 自动探测宿主机存活的 `vscode-ipc-*.sock`，通过 `/proc` 匹配对应 `extensionHost` 进程、精确版本的 `remote-cli/code` 以及工作区下的 `*.code-workspace` 全部 `folders`；
  - 多根工作区（如 `master.code-workspace` 下同时挂载多个功能工作区）中的文件会精准路由到该多根窗口并跳到对应绝对路径与行号，避免同名文件混淆和串窗；
  - 同级未挂载进 `.code-workspace` 的兄弟工作区会自动复用该多根窗口打开文件，**不修改你的 `.code-workspace` 文件**；
  - 打开工作区目录时自动保留多根窗口，不会覆盖或拆散已有工作区；
  - 当本地未打开活跃 VS Code Remote 窗口时，自动回退调用客户端 `vscode://vscode-remote/ssh-remote+<别名>...` 唤起窗口。
- **自定义脚本预设**：
  - 可在 **设置 → 插件 → 外部打开** 中添加任意宿主机可执行脚本；
  - Daemon 通过 `stdin` 向脚本传入结构化 JSON 上下文，方便你在打开 VS Code 前后执行任意自定义操作。
- **快捷键与 Command Center**：
  - `Cmd+Shift+O` / `Ctrl+Shift+O`：用外部工具打开当前文件或工作区
  - `Cmd+Alt+O` / `Ctrl+Alt+O`：切换自动接管文件链接点击

## 安装方式

```bash
paseo plugin install git:https://github.com/XDwanj/paseo-open-in.git
```

更新到最新版本：

```bash
paseo plugin update paseo-open-in
```

## 自定义脚本协议

当预设类型为自定义脚本时，Daemon 会在目标工作区目录（不存在时回退至用户主目录）执行你配置的命令，注入 `VSCODE_IPC_HOOK_CLI` 与 `PASEO_VSCODE_REMOTE_CLI` 环境变量（若检测到），并通过 `stdin` 传入如下 JSON：

```json
{
  "action": "open_file",
  "presetId": "my-script",
  "presetName": "我的自定义脚本",
  "workspaceId": "ws_...",
  "workspaceDir": "/path/to/workspace",
  "workspaceName": "my-workspace",
  "filePath": "/path/to/workspace/src/main.go",
  "lineStart": 42,
  "lineEnd": 50,
  "sshHostAlias": "dadao.xdwanj",
  "vscodeIpcSocket": "/run/user/1000/vscode-ipc-xxx.sock",
  "vscodeRemoteCli": "/home/user/.vscode-server/.../bin/remote-cli/code",
  "matchedWindowCwd": "/path/to/master",
  "matchedWorkspaceFile": "/path/to/master/master.code-workspace",
  "matchReason": "exact_folder",
  "fallbackUrl": "vscode://vscode-remote/ssh-remote+dadao.xdwanj/path/to/workspace/src/main.go:42"
}
```

脚本执行成功时，可选在 `stdout` 输出一段 JSON 来定制提示信息，或让 Paseo 客户端打开指定协议链接（如 `vscode://` 或本地自定义 URL Scheme）：

```json
{ "message": "已通过自定义脚本打开" }
```

或：

```json
{ "fallbackUrl": "vscode://vscode-remote/ssh-remote+dadao.xdwanj/path/to/file.go:42" }
```

完整示例见 [examples/custom-opener.py](examples/custom-opener.py)。

## 本地开发与测试

```bash
npm install
npm run typecheck
npm test
```

## 开源协议

MIT
