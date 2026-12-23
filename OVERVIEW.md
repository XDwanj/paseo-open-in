# 外部打开

将 Paseo 聊天中的文件路径与工作区直接通过 VS Code 或宿主机自定义脚本打开。

## 工作原理

本插件在每个工作区右上角添加「打开」下拉菜单，并监听工作区的文件标签页导航。开启「自动接管文件链接点击」后，点击聊天中的文件路径链接时会自动将目标文件、行号与工作区上下文交由宿主机执行，并关闭 Paseo 弹出的临时文件标签页。

针对 Linux 远程开发机上的 VS Code Remote SSH，内置智能路由器会探测存活的 `vscode-ipc-*.sock`，解析已打开的 `.code-workspace` 多根目录列表，并通过对应版本的 `remote-cli/code` 在匹配窗口中无弹窗直接打开目标文件与行号。位于多根工作区同级但未挂载的兄弟工作区会直接复用该多根窗口，不修改 `.code-workspace` 配置。当未检测到活跃窗口时，自动回退由客户端打开 `vscode://vscode-remote/ssh-remote+<别名>` 链接。

如需自定义打开前后的扩展动作，可在「设置 → 插件 → 外部打开」中登记任意宿主机脚本。插件会通过 stdin 向脚本传入包含文件路径、行号、工作区目录、检测到的 VS Code IPC socket、匹配工作区文件和兜底链接的 JSON。

## 配置与使用

- 要求 Paseo 版本 `>=0.20.0`。
- 内置 VS Code IPC 路由适用于运行 VS Code Remote SSH 的 Linux 宿主机；兜底 `vscode://` 链接支持各桌面端。
- 可在「设置 → 插件 → 外部打开」配置 SSH 主机别名、自定义脚本预设与自动接管开关，并通过「立即检测」核对当前识别到的多根窗口。
- 支持工作区右上角「打开」下拉菜单及快捷键（`Mod+Shift+O` 打开、`Mod+Alt+O` 切换自动接管）。

## 权限与边界

- **持久化配置**：`autoRedirectFileClicks`、`closeRedirectedTab`、`defaultPresetId`、`sshHostAlias` 及 `presets`（宿主机级配置）。
- **宿主机访问**：读取当前用户的 `/run/user/<uid>/vscode-ipc-*.sock`、对应 VS Code 进程的 `/proc/<pid>` 元数据以及 `.code-workspace` 文件；在宿主机本地调用 `remote-cli/code` 或用户显式配置的自定义脚本。
- **数据隐私**：所有路由与执行仅在你的 Paseo 客户端与宿主机 Daemon 之间完成，不向外部服务发送任何数据。
