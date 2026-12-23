import os from "node:os";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  getSettingsRpc,
  openInSettings,
  openInSettingsSchema,
  openTargetRpc,
  probeWindowsRpc,
  settingsWatchSub,
  type OpenInSettings,
} from "./shared/contracts";
import { executeOpenTarget } from "./server/opener";
import { discoverActiveVsCodeWindows } from "./server/vscode-router";

const DEFAULT_SETTINGS: OpenInSettings = openInSettingsSchema.parse({});

export default function contribute(server: PluginServerContext) {
  const settingsHandle = server.registerSettings(openInSettings);

  async function readCurrentSettings(): Promise<OpenInSettings> {
    const state = await settingsHandle.read();
    if (state.status === "ready") {
      return state.values;
    }
    return DEFAULT_SETTINGS;
  }

  server.handle(getSettingsRpc, async () => {
    return readCurrentSettings();
  });

  server.handle(openTargetRpc, async (input) => {
    const settings = await readCurrentSettings();
    return executeOpenTarget(input, settings);
  });

  server.handle(probeWindowsRpc, async () => {
    const windows = await discoverActiveVsCodeWindows({ bypassCache: true });
    return {
      hostname: os.hostname(),
      windows: windows.map((w) => ({
        socketPath: w.socketPath,
        cwd: w.cwd,
        workspaceFile: w.workspaceFile,
        folders: w.folders,
        source: w.source,
      })),
    };
  });

  server.handle(settingsWatchSub, async (_input, { push }) => {
    const initial = await readCurrentSettings();
    push(initial);
    const unsubscribe = settingsHandle.subscribe((next) => {
      if (next.status === "ready") {
        push(next.values);
      }
    });
    return () => {
      unsubscribe();
    };
  });

  return () => {};
}
