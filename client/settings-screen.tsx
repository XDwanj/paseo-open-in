import { type PluginSurfaceProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  Icon,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import {
  DEFAULT_PRESET_ID,
  openInSettings,
  probeWindowsRpc,
  type OpenPreset,
} from "../shared/contracts";

function slugifyId(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || `script-${Date.now().toString(36)}`;
}

function parseArgsLine(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const args: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current) args.push(current);
  return args;
}

export function OpenInSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(openInSettings);
  const probeWindows = useRpc(probeWindowsRpc);
  const toast = useToast();

  const [draftSshAlias, setDraftSshAlias] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newCommand, setNewCommand] = useState("");
  const [newArgs, setNewArgs] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const probe = useMutation({
    mutationFn: () => probeWindows({}),
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to inspect VS Code windows");
    },
  });

  const fontSizeBase = theme.fontSize?.base ?? 14;
  const fontSizeSm = theme.fontSize?.sm ?? 12;

  const styles = useMemo(
    () => ({
      container: {
        gap: layout.compact ? 16 : 20,
      },
      muted: {
        color: theme.colors.foregroundMuted,
        fontSize: fontSizeSm,
      },
      body: {
        color: theme.colors.foreground,
        fontSize: fontSizeBase,
      },
      errorText: {
        color: theme.colors.statusDanger,
        fontSize: fontSizeSm,
      },
      input: {
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        color: theme.colors.foreground,
        backgroundColor: theme.colors.surface0,
        fontSize: fontSizeBase,
      },
      button: {
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 8,
        backgroundColor: theme.colors.surface2,
        alignSelf: "flex-start" as const,
      },
      buttonRow: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
      },
      presetMeta: {
        flex: 1,
        gap: 2,
      },
      presetRow: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        gap: 12,
      },
      windowCard: {
        padding: 10,
        borderRadius: 8,
        backgroundColor: theme.colors.surface1,
        gap: 4,
      },
    }),
    [theme, layout.compact, fontSizeBase, fontSizeSm],
  );

  if (settings.status === "loading") {
    return <Text style={styles.muted}>Loading Open In settings...</Text>;
  }

  if (settings.status === "error") {
    return <Text style={styles.errorText}>Failed to load settings: {String(settings.error)}</Text>;
  }

  if (settings.status === "invalid") {
    return (
      <SettingsSection title="Open In">
        <SettingsCard>
          <SettingsRow label="Invalid settings data" error={String(settings.error)}>
            <SettingsAction
              label="Reset to defaults"
              actionLabel="Reset"
              onPress={() => void settings.reset()}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    );
  }

  const values = settings.values;
  const revision = settings.revision;
  const presets = values.presets;

  async function savePatch(patch: Partial<typeof values>, successMsg?: string) {
    const ok = await settings.save({ ...values, ...patch }, revision);
    if (ok && successMsg) {
      toast.show(successMsg, { variant: "success" });
    } else if (!ok) {
      toast.error("Failed to save Open In settings");
    }
  }

  async function handleSaveSshAlias() {
    if (draftSshAlias === null) return;
    await savePatch({ sshHostAlias: draftSshAlias.trim() }, "SSH host alias saved");
    setDraftSshAlias(null);
  }

  async function handleAddScriptPreset() {
    const trimmedName = newName.trim();
    const trimmedCommand = newCommand.trim();
    if (!trimmedName || !trimmedCommand) {
      setFormError("Both preset name and script command are required.");
      return;
    }
    setFormError(null);

    let id = slugifyId(trimmedName);
    const existingIds = new Set(presets.map((p) => p.id));
    while (existingIds.has(id)) {
      id = `${id}-${Math.floor(Math.random() * 1000)}`;
    }

    const nextPreset: OpenPreset = {
      id,
      name: trimmedName,
      kind: "script",
      command: trimmedCommand,
      args: parseArgsLine(newArgs),
    };

    const ok = await settings.save(
      {
        ...values,
        presets: [...presets, nextPreset],
      },
      revision,
    );
    if (ok) {
      setNewName("");
      setNewCommand("");
      setNewArgs("");
      toast.show(`Added preset "${trimmedName}"`, { variant: "success" });
    } else {
      toast.error("Failed to save preset");
    }
  }

  async function handleRemovePreset(id: string) {
    if (id === DEFAULT_PRESET_ID || presets.length <= 1) return;
    const remaining = presets.filter((p) => p.id !== id);
    const nextDefault =
      values.defaultPresetId === id ? (remaining[0]?.id ?? DEFAULT_PRESET_ID) : values.defaultPresetId;
    await savePatch(
      {
        presets: remaining,
        defaultPresetId: nextDefault,
      },
      "Preset removed",
    );
  }

  return (
    <View style={styles.container}>
      <SettingsSection title="Behavior">
        <SettingsCard>
          <SettingsSwitch
            label="Auto-open file links"
            hint="Automatically open clicked chat file links in your default preset (VS Code / custom script)."
            value={values.autoRedirectFileClicks}
            disabled={settings.saving}
            onValueChange={(next) => void savePatch({ autoRedirectFileClicks: next })}
          />
          <SettingsSwitch
            label="Close Paseo file tab after redirect"
            hint="Close the temporary Paseo file tab after handing off to VS Code so repeated clicks always trigger."
            value={values.closeRedirectedTab}
            disabled={settings.saving || !values.autoRedirectFileClicks}
            onValueChange={(next) => void savePatch({ closeRedirectedTab: next })}
          />
          <SettingsSelect
            label="Default opener"
            hint="Used for automatic file link redirects, Cmd+Shift+O, and the Open in header button."
            value={values.defaultPresetId}
            disabled={settings.saving}
            options={presets.map((p) => ({ label: p.name, value: p.id }))}
            onValueChange={(next) => void savePatch({ defaultPresetId: next })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Remote SSH Fallback">
        <SettingsCard>
          <SettingsInput
            label="SSH host alias"
            hint="Used for vscode://vscode-remote/ssh-remote+<alias> when no active VS Code Remote IPC window is detected. Leave empty to use host hostname."
            initialValue={values.sshHostAlias}
            placeholder="e.g. dadao.xdwanj"
            onChangeText={(text) => setDraftSshAlias(text)}
          />
          <SettingsAction
            label="Save SSH alias"
            actionLabel="Save"
            disabled={settings.saving || draftSshAlias === null}
            onPress={() => void handleSaveSshAlias()}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Opener Presets">
        <SettingsCard>
          {presets.map((preset) => (
            <SettingsRow
              key={preset.id}
              label={preset.name}
              hint={
                preset.kind === "vscode"
                  ? "Built-in smart multi-root VS Code IPC router"
                  : `${preset.command}${preset.args.length ? ` ${preset.args.join(" ")}` : ""}`
              }
            >
              <View style={styles.presetRow}>
                <Text style={styles.muted}>
                  {preset.id === values.defaultPresetId ? "Default" : preset.kind}
                </Text>
                {preset.id !== DEFAULT_PRESET_ID ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${preset.name}`}
                    onPress={() => void handleRemovePreset(preset.id)}
                    style={styles.button}
                  >
                    <View style={styles.buttonRow}>
                      <Icon name="Trash2" size={14} color={theme.colors.statusDanger} />
                      <Text style={styles.errorText}>Remove</Text>
                    </View>
                  </Pressable>
                ) : null}
              </View>
            </SettingsRow>
          ))}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Add Custom Script Preset">
        <SettingsCard>
          <SettingsRow
            label="Script protocol"
            hint="Paseo daemon runs your command on the host and passes a JSON payload on stdin containing filePath, lineStart, workspaceDir, vscodeIpcSocket, vscodeRemoteCli, matchedWorkspaceFile, and fallbackUrl."
          >
            <View style={{ gap: 10 }}>
              <TextInput
                value={newName}
                onChangeText={setNewName}
                placeholder="Preset name (e.g. My VS Code Script)"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={styles.input}
              />
              <TextInput
                value={newCommand}
                onChangeText={setNewCommand}
                placeholder="Executable path (e.g. ~/dotfiles/bin/paseo-open-vscode)"
                placeholderTextColor={theme.colors.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.input}
              />
              <TextInput
                value={newArgs}
                onChangeText={setNewArgs}
                placeholder="Optional arguments (space-separated)"
                placeholderTextColor={theme.colors.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.input}
              />
              {formError ? <Text style={styles.errorText}>{formError}</Text> : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Add custom script preset"
                onPress={() => void handleAddScriptPreset()}
                style={styles.button}
              >
                <View style={styles.buttonRow}>
                  <Icon name="Plus" size={14} color={theme.colors.foreground} />
                  <Text style={styles.body}>Add Script Preset</Text>
                </View>
              </Pressable>
            </View>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Diagnostics">
        <SettingsCard>
          <SettingsAction
            label="Inspect active VS Code Remote windows"
            hint="Verify which VS Code IPC sockets and multi-root .code-workspace folders are detected on this host."
            actionLabel={probe.isPending ? "Scanning..." : "Scan"}
            disabled={probe.isPending}
            onPress={() => probe.mutate()}
          />
          {probe.data ? (
            <SettingsRow
              label={`Detected ${probe.data.windows.length} active window(s)`}
              hint={`Daemon hostname: ${probe.data.hostname}`}
            >
              <View style={{ gap: 8 }}>
                {probe.data.windows.length === 0 ? (
                  <Text style={styles.muted}>
                    No active VS Code Remote SSH window found. Opens will fall back to vscode:// URL.
                  </Text>
                ) : (
                  probe.data.windows.map((win) => (
                    <View key={win.socketPath} style={styles.windowCard}>
                      <Text style={styles.body}>
                        {win.workspaceFile ?? win.cwd} ({win.source})
                      </Text>
                      <Text style={styles.muted}>
                        Folders ({win.folders.length}): {win.folders.join(", ")}
                      </Text>
                    </View>
                  ))
                )}
              </View>
            </SettingsRow>
          ) : null}
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
