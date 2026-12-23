#!/usr/bin/env python3
"""Example custom opener script for paseo-open-in.

Reads the JSON payload from stdin, optionally performs custom logic,
and opens the target file/workspace in VS Code via the detected Remote IPC socket.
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
        # Ask Paseo client to open fallbackUrl (vscode://vscode-remote/...)
        print(json.dumps({"fallbackUrl": payload["fallbackUrl"]}))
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
    print(json.dumps({"message": f"Opened via custom script: {args[-1]}"}))


if __name__ == "__main__":
    main()
