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
      toast.error(err instanceof Error ? err.message : "检测活跃 VS Code 窗口失败");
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
    return <Text style={styles.muted}>正在加载外部打开设置...</Text>;
  }

  if (settings.status === "error") {
    return <Text style={styles.errorText}>加载设置失败：{String(settings.error)}</Text>;
  }

  if (settings.status === "invalid") {
    return (
      <SettingsSection title="外部打开">
        <SettingsCard>
          <SettingsRow label="设置数据格式无效" error={String(settings.error)}>
            <SettingsAction
              label="恢复默认配置"
              actionLabel="重置"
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
      toast.error("保存外部打开设置失败");
    }
  }

  async function handleSaveSshAlias() {
    if (draftSshAlias === null) return;
    await savePatch({ sshHostAlias: draftSshAlias.trim() }, "SSH 主机别名已保存");
    setDraftSshAlias(null);
  }

  async function handleAddScriptPreset() {
    const trimmedName = newName.trim();
    const trimmedCommand = newCommand.trim();
    if (!trimmedName || !trimmedCommand) {
      setFormError("请同时填写预设名称和可执行脚本路径。");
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
      toast.show(`已添加预设「${trimmedName}」`, { variant: "success" });
    } else {
      toast.error("保存自定义脚本预设失败");
    }
  }

  async function handleRemovePreset(id: string) {
    if (id === DEFAULT_PRESET_ID || presets.length <= 1) return;
    const remaining = presets.filter((p) => p.id !== id);
    const nextDefault =
      values.defaultPresetId === id
        ? (remaining[0]?.id ?? DEFAULT_PRESET_ID)
        : values.defaultPresetId;
    await savePatch(
      {
        presets: remaining,
        defaultPresetId: nextDefault,
      },
      "已删除该预设",
    );
  }

  return (
    <View style={styles.container}>
      <SettingsSection title="基础行为">
        <SettingsCard>
          <SettingsSwitch
            label="自动接管文件链接点击"
            hint="在聊天中点击文件路径链接时，自动交由默认打开方式（VS Code 或自定义脚本）打开。"
            value={values.autoRedirectFileClicks}
            disabled={settings.saving}
            onValueChange={(next) => void savePatch({ autoRedirectFileClicks: next })}
          />
          <SettingsSwitch
            label="跳转后自动关闭临时文件标签页"
            hint="将文件交给外部工具打开后立即关闭 Paseo 刚弹出的临时文件 tab，减少界面闪烁并确保重复点击可再次触发。"
            value={values.closeRedirectedTab}
            disabled={settings.saving || !values.autoRedirectFileClicks}
            onValueChange={(next) => void savePatch({ closeRedirectedTab: next })}
          />
          <SettingsSwitch
            label="IPC 打开后将 VS Code 切到前台"
            hint="通过远程 IPC 打开文件后唤起本地 VS Code 窗口置顶（双屏或不想弹系统协议确认时可关闭）。"
            value={values.focusAppAfterIpc}
            disabled={settings.saving}
            onValueChange={(next) => void savePatch({ focusAppAfterIpc: next })}
          />
          <SettingsSelect
            label="默认打开方式"
            hint="用于自动接管文件链接、快捷键（Cmd+Shift+O）以及右上角「打开方式」按钮。"
            value={values.defaultPresetId}
            disabled={settings.saving}
            options={presets.map((p) => ({ label: p.name, value: p.id }))}
            onValueChange={(next) => void savePatch({ defaultPresetId: next })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Remote SSH 兜底配置">
        <SettingsCard>
          <SettingsInput
            label="SSH 主机别名"
            hint="当本机未检测到活跃 VS Code Remote 窗口时，用于拼装 vscode://vscode-remote/ssh-remote+<别名> 唤起本地 VS Code。留空默认使用服务端主机名。"
            initialValue={values.sshHostAlias}
            placeholder="例如：dadao.xdwanj"
            onChangeText={(text) => setDraftSshAlias(text)}
          />
          <SettingsAction
            label="保存 SSH 主机别名"
            actionLabel="保存"
            disabled={settings.saving || draftSshAlias === null}
            onPress={() => void handleSaveSshAlias()}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="已配置的打开方式">
        <SettingsCard>
          {presets.map((preset) => (
            <SettingsRow
              key={preset.id}
              label={preset.name}
              hint={
                preset.kind === "vscode"
                  ? "内置智能多根 VS Code Remote IPC 路由（不修改 .code-workspace）"
                  : `${preset.command}${preset.args.length ? ` ${preset.args.join(" ")}` : ""}`
              }
            >
              <View style={styles.presetRow}>
                <Text style={styles.muted}>
                  {preset.id === values.defaultPresetId
                    ? "当前默认"
                    : preset.kind === "script"
                      ? "自定义脚本"
                      : "内置"}
                </Text>
                {preset.id !== DEFAULT_PRESET_ID ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`删除预设 ${preset.name}`}
                    onPress={() => void handleRemovePreset(preset.id)}
                    style={styles.button}
                  >
                    <View style={styles.buttonRow}>
                      <Icon name="Trash2" size={14} color={theme.colors.statusDanger} />
                      <Text style={styles.errorText}>删除</Text>
                    </View>
                  </Pressable>
                ) : null}
              </View>
            </SettingsRow>
          ))}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="添加自定义脚本预设">
        <SettingsCard>
          <SettingsRow
            label="脚本调用协议"
            hint="Daemon 在宿主机执行你的脚本，并通过 stdin 传入 JSON（包含 filePath、lineStart、workspaceDir、vscodeIpcSocket、vscodeRemoteCli、matchedWorkspaceFile、fallbackUrl 等字段）。"
          >
            <View style={{ gap: 10 }}>
              <TextInput
                value={newName}
                onChangeText={setNewName}
                placeholder="预设名称（例如：我的 VS Code 脚本）"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={styles.input}
              />
              <TextInput
                value={newCommand}
                onChangeText={setNewCommand}
                placeholder="可执行文件路径（例如：~/dotfiles/bin/paseo-open-vscode）"
                placeholderTextColor={theme.colors.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.input}
              />
              <TextInput
                value={newArgs}
                onChangeText={setNewArgs}
                placeholder="可选参数（空格分隔，支持引号）"
                placeholderTextColor={theme.colors.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.input}
              />
              {formError ? <Text style={styles.errorText}>{formError}</Text> : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="添加自定义脚本预设"
                onPress={() => void handleAddScriptPreset()}
                style={styles.button}
              >
                <View style={styles.buttonRow}>
                  <Icon name="Plus" size={14} color={theme.colors.foreground} />
                  <Text style={styles.body}>添加脚本预设</Text>
                </View>
              </Pressable>
            </View>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="连接诊断">
        <SettingsCard>
          <SettingsAction
            label="检测活跃的 VS Code Remote 窗口"
            hint="查看当前宿主机检测到的 VS Code IPC socket 以及已展开的多根 .code-workspace 目录列表。"
            actionLabel={probe.isPending ? "检测中..." : "立即检测"}
            disabled={probe.isPending}
            onPress={() => probe.mutate()}
          />
          {probe.data ? (
            <SettingsRow
              label={`共检测到 ${probe.data.windows.length} 个活跃窗口`}
              hint={`宿主机名称：${probe.data.hostname}`}
            >
              <View style={{ gap: 8 }}>
                {probe.data.windows.length === 0 ? (
                  <Text style={styles.muted}>
                    未检测到活跃的 VS Code Remote SSH 窗口，打开时将自动回退至 vscode:// 链接。
                  </Text>
                ) : (
                  probe.data.windows.map((win) => (
                    <View key={win.socketPath} style={styles.windowCard}>
                      <Text style={styles.body}>
                        {win.workspaceFile ?? win.cwd}（
                        {win.source === "extensionHost" ? "主窗口" : "终端进程"}）
                      </Text>
                      <Text style={styles.muted}>
                        覆盖目录（{win.folders.length}）：{win.folders.join("，")}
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
