import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const SETTINGS_ID = "open-in";
export const DEFAULT_PRESET_ID = "vscode-smart";

export const openPresetSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: z.enum(["vscode", "script"]),
  command: z.string().default(""),
  args: z.array(z.string()).default([]),
});

export type OpenPreset = z.infer<typeof openPresetSchema>;

export const DEFAULT_PRESETS: OpenPreset[] = [
  {
    id: DEFAULT_PRESET_ID,
    name: "VS Code（智能多根工作区）",
    kind: "vscode",
    command: "",
    args: [],
  },
];

export const openInSettingsSchema = z.object({
  autoRedirectFileClicks: z.boolean().default(true),
  closeRedirectedTab: z.boolean().default(true),
  focusAppAfterIpc: z.boolean().default(true),
  defaultPresetId: z.string().default(DEFAULT_PRESET_ID),
  sshHostAlias: z.string().default(""),
  presets: z.array(openPresetSchema).default(DEFAULT_PRESETS),
});

export type OpenInSettings = z.infer<typeof openInSettingsSchema>;

export const openInSettings = defineSettings({
  id: SETTINGS_ID,
  scope: "host",
  version: 1,
  schema: openInSettingsSchema,
});

export const openTargetInputSchema = z.object({
  action: z.enum(["open_file", "open_workspace"]),
  workspaceId: z.string().optional(),
  workspaceDir: z.string().min(1),
  workspaceName: z.string().optional(),
  filePath: z.string().optional(),
  lineStart: z.number().int().positive().optional(),
  lineEnd: z.number().int().positive().optional(),
  presetId: z.string().optional(),
});

export type OpenTargetInput = z.infer<typeof openTargetInputSchema>;

export const openTargetOutputSchema = z.object({
  ok: z.boolean(),
  mode: z.enum(["ipc", "script", "fallback_url", "error"]),
  message: z.string(),
  fallbackUrl: z.string().optional(),
  matchedWindow: z.string().optional(),
});

export type OpenTargetOutput = z.infer<typeof openTargetOutputSchema>;

export const openTargetRpc = defineRpc({
  name: "open_in.open_target",
  input: openTargetInputSchema,
  output: openTargetOutputSchema,
});

export const getSettingsRpc = defineRpc({
  name: "open_in.get_settings",
  input: z.object({}),
  output: openInSettingsSchema,
});

export const probeWindowsRpc = defineRpc({
  name: "open_in.probe_windows",
  input: z.object({}),
  output: z.object({
    hostname: z.string(),
    windows: z.array(
      z.object({
        socketPath: z.string(),
        cwd: z.string(),
        workspaceFile: z.string().nullable(),
        folders: z.array(z.string()),
        source: z.enum(["extensionHost", "process"]),
      }),
    ),
  }),
});

export const settingsWatchSub = defineSubscription({
  name: "open_in.settings_watch",
  input: z.object({}),
  event: openInSettingsSchema,
});
