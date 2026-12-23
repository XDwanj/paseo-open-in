#!/usr/bin/env python3
"""paseo-open-in 自定义打开脚本示例。

从 stdin 读取 Paseo 插件传入的 JSON 上下文，可在打开 VS Code 前后加入任意自定义逻辑，
然后通过检测到的 Remote IPC socket 无弹窗打开目标文件或工作区。
"""

import json
import os
import subprocess
import sys


def main() -> None:
    payload = json.load(sys.stdin)
    cli = payload.get("vscodeRemoteCli")
    sock = payload.get("vscodeIpcSocket")

    if not cli or not sock:
        # 本机无活跃 VS Code Remote 窗口时，通知 Paseo 客户端使用兜底链接唤起
        print(json.dumps({"fallbackUrl": payload["fallbackUrl"]}, ensure_ascii=False))
        return

    env = os.environ.copy()
    env["VSCODE_IPC_HOOK_CLI"] = sock

    action = payload.get("action")
    file_path = payload.get("filePath")
    line_start = payload.get("lineStart")

    if action == "open_file" and file_path:
        target = f"{file_path}:{line_start}" if line_start else file_path
        args = [cli, "-r", "-g", target] if line_start else [cli, "-r", target]
    elif payload.get("matchedWorkspaceFile"):
        args = [cli, "-r", payload["matchedWorkspaceFile"]]
    else:
        args = [cli, "-n", payload["workspaceDir"]]

    subprocess.run(args, env=env, check=True)
    print(json.dumps({"message": f"已通过自定义脚本打开：{args[-1]}"}, ensure_ascii=False))


if __name__ == "__main__":
    main()
