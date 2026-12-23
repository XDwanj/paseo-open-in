import { settingsRpc } from "@getpaseo/plugin";
import {
  openExternalUrl,
  type PluginButtonMenuEntry,
  type PluginButtonRegistration,
  type PluginClientContext,
  type PluginLayoutTab,
  type PluginWorkspaceLayoutState,
} from "@getpaseo/plugin/client";
import {
  getSettingsRpc,
  openInSettingsSchema,
  openTargetRpc,
  SETTINGS_ID,
  settingsWatchSub,
  type OpenInSettings,
  type OpenPreset,
  type OpenTargetInput,
} from "../shared/contracts";

type WorkspaceEntry = Awaited<
  ReturnType<PluginClientContext["paseo"]["workspaces"]["list"]>
>["entries"][number];

interface TrackedWorkspaceInfo {
  id: string;
  directory: string;
  name: string;
}

interface WorkspaceBinding {
  info: TrackedWorkspaceInfo;
  button: PluginButtonRegistration;
  unsubscribeLayout: () => void;
  lastNonFileTabId: string | null;
  knownFileTabSigs: Map<string, string>;
  lastFocusedTabId: string | null;
  lastExplorerActiveTabId: string | null;
  lastTriggeredKey: string | null;
  lastTriggeredAt: number;
}

const DEFAULT_SETTINGS: OpenInSettings = openInSettingsSchema.parse({});
const DEDUP_WINDOW_MS = 450;

function basenameOf(filePath: string): string {
  const parts = filePath.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

function getWorkspaceDir(workspace: WorkspaceEntry): string | null {
  return workspace.workspaceDirectory ?? workspace.projectRootPath ?? null;
}

function fileTabSignature(tab: PluginLayoutTab): string {
  const pathVal = typeof tab.params.path === "string" ? tab.params.path : "";
  const lineStart = typeof tab.params.lineStart === "number" ? tab.params.lineStart : "";
  const lineEnd = typeof tab.params.lineEnd === "number" ? tab.params.lineEnd : "";
  return `${pathVal}#${lineStart}-${lineEnd}`;
}

export function extractActiveFileTab(state: PluginWorkspaceLayoutState): PluginLayoutTab | null {
  if (state.focusedTabId) {
    const focused = state.tabs.find((t) => t.id === state.focusedTabId);
    if (focused && focused.panelId === "paseo/file" && typeof focused.params.path === "string") {
      return focused;
    }
  }
  const explorerPane = state.panes.find((p) => p.kind === "explorer");
  if (explorerPane?.activeTabId) {
    const expTab = state.tabs.find((t) => t.id === explorerPane.activeTabId);
    if (expTab && expTab.panelId === "paseo/file" && typeof expTab.params.path === "string") {
      return expTab;
    }
  }
  return null;
}

function getActivePreset(settings: OpenInSettings): OpenPreset | null {
  if (settings.presets.length === 0) return null;
  return (
    settings.presets.find((p) => p.id === settings.defaultPresetId) ??
    settings.presets[0] ??
    null
  );
}

export class OpenInWorkspaceController {
  private readonly client: PluginClientContext;
  private readonly bindings = new Map<string, WorkspaceBinding>();
  private settings: OpenInSettings = DEFAULT_SETTINGS;
  private disposed = false;
  private stopSettingsWatch: (() => void) | null = null;
  private stopWorkspaceEvents: (() => void) | null = null;
  private releaseWorkspaceSub: (() => Promise<void>) | null = null;

  constructor(client: PluginClientContext) {
    this.client = client;
  }

  start(): void {
    this.stopSettingsWatch = this.client.subscribe(
      settingsWatchSub,
      {},
      (next) => {
        this.settings = next;
        this.refreshAllButtons();
      },
    );

    void this.client
      .rpc(getSettingsRpc, {})
      .then((initial) => {
        if (this.disposed) return;
        this.settings = initial;
        this.refreshAllButtons();
      })
      .catch(() => {
        // Keep defaults until subscription delivers settings.
      });

    void this.startWorkspaceDiscovery();
  }

  dispose(): void {
    this.disposed = true;
    this.stopSettingsWatch?.();
    this.stopSettingsWatch = null;
    this.stopWorkspaceEvents?.();
    this.stopWorkspaceEvents = null;
    const release = this.releaseWorkspaceSub;
    this.releaseWorkspaceSub = null;
    if (release) {
      void release().catch(() => {});
    }
    for (const binding of this.bindings.values()) {
      binding.unsubscribeLayout();
      binding.button.remove();
    }
    this.bindings.clear();
  }

  getSettings(): OpenInSettings {
    return this.settings;
  }

  async patchSettings(patch: Partial<OpenInSettings>): Promise<OpenInSettings | null> {
    const rpcSet = settingsRpc(SETTINGS_ID);
    const current = await this.client.rpc(rpcSet.read, {});
    if (current.status !== "ready") {
      return null;
    }
    const parsed = openInSettingsSchema.parse(current.values);
    const next: OpenInSettings = {
      ...parsed,
      ...patch,
    };
    const written = await this.client.rpc(rpcSet.write, {
      revision: current.revision,
      values: next,
    });
    if (written.status === "saved") {
      const saved = openInSettingsSchema.parse(written.values);
      this.settings = saved;
      this.refreshAllButtons();
      return saved;
    }
    return null;
  }

  async openWorkspaceOrFocusedFile(
    workspaceId: string,
    workspaceDir: string,
    workspaceName?: string,
    presetId?: string,
    forceWorkspace = false,
  ): Promise<void> {
    const layout = this.client.workspaceLayout(workspaceId);
    const activeFile = forceWorkspace ? null : extractActiveFileTab(layout.get());

    const input: OpenTargetInput = activeFile
      ? {
          action: "open_file",
          workspaceId,
          workspaceDir,
          workspaceName,
          filePath: String(activeFile.params.path),
          lineStart:
            typeof activeFile.params.lineStart === "number"
              ? activeFile.params.lineStart
              : undefined,
          lineEnd:
            typeof activeFile.params.lineEnd === "number" ? activeFile.params.lineEnd : undefined,
          presetId,
        }
      : {
          action: "open_workspace",
          workspaceId,
          workspaceDir,
          workspaceName,
          presetId,
        };

    await this.invokeOpen(input);
  }

  async invokeOpen(input: OpenTargetInput): Promise<void> {
    const selectedPreset = input.presetId
      ? this.settings.presets.find((p) => p.id === input.presetId)
      : getActivePreset(this.settings);
    const optimisticFocus =
      this.settings.focusAppAfterIpc && selectedPreset?.kind === "vscode";

    // Start bringing VS Code to the foreground in parallel with the daemon RPC
    // so the window switch feels instantaneous instead of waiting for two relay hops.
    if (optimisticFocus) {
      void openExternalUrl("vscode://").catch(() => {});
    }

    const result = await this.client.rpc(openTargetRpc, input);
    if (!result.ok) {
      throw new Error(result.message);
    }
    if (result.fallbackUrl && !(optimisticFocus && result.fallbackUrl === "vscode://")) {
      await openExternalUrl(result.fallbackUrl);
    }
  }

  private async startWorkspaceDiscovery(): Promise<void> {
    try {
      const listResult = await this.client.paseo.workspaces.list({ subscribe: {} });
      if (this.disposed) {
        await listResult.subscription?.release();
        return;
      }

      if (listResult.subscription) {
        const sub = listResult.subscription;
        this.releaseWorkspaceSub = () => sub.release();
      }

      for (const ws of listResult.entries) {
        this.upsertWorkspace(ws);
      }

      this.stopWorkspaceEvents = this.client.paseo.workspaces.subscribe((update) => {
        if (this.disposed) return;
        if (update.kind === "upsert") {
          this.upsertWorkspace(update.workspace);
        } else if (update.kind === "remove") {
          this.removeWorkspace(update.id);
        }
      });
    } catch (err) {
      console.error("[paseo-open-in] failed to subscribe workspaces:", err);
    }
  }

  private upsertWorkspace(workspace: WorkspaceEntry): void {
    if (workspace.background || workspace.archivingAt) {
      this.removeWorkspace(workspace.id);
      return;
    }

    const directory = getWorkspaceDir(workspace);
    if (!directory) return;

    const info: TrackedWorkspaceInfo = {
      id: workspace.id,
      directory,
      name: workspace.title || workspace.name || basenameOf(directory),
    };

    const existing = this.bindings.get(workspace.id);
    if (existing) {
      existing.info = info;
      this.updateHeaderButton(existing);
      return;
    }

    const layout = this.client.workspaceLayout(workspace.id);
    const initialState = layout.get();
    const knownFileTabSigs = new Map<string, string>();
    for (const tab of initialState.tabs) {
      if (tab.panelId === "paseo/file") {
        knownFileTabSigs.set(tab.id, fileTabSignature(tab));
      }
    }

    const initialFocused = initialState.focusedTabId
      ? initialState.tabs.find((t) => t.id === initialState.focusedTabId)
      : null;
    const initialExplorer = initialState.panes.find((p) => p.kind === "explorer");

    const binding: WorkspaceBinding = {
      info,
      button: this.client.addHeaderButton({
        id: "open-in",
        workspaceId: workspace.id,
        button: this.buildButtonDescriptor(info, initialState),
      }),
      unsubscribeLayout: () => {},
      lastNonFileTabId:
        initialFocused && initialFocused.panelId !== "paseo/file" ? initialFocused.id : null,
      knownFileTabSigs,
      lastFocusedTabId: initialState.focusedTabId,
      lastExplorerActiveTabId: initialExplorer?.activeTabId ?? null,
      lastTriggeredKey: null,
      lastTriggeredAt: 0,
    };

    binding.unsubscribeLayout = layout.subscribe(() => {
      if (this.disposed) return;
      this.handleLayoutChange(binding);
    });

    this.bindings.set(workspace.id, binding);
  }

  private removeWorkspace(workspaceId: string): void {
    const binding = this.bindings.get(workspaceId);
    if (!binding) return;
    binding.unsubscribeLayout();
    binding.button.remove();
    this.bindings.delete(workspaceId);
  }

  private refreshAllButtons(): void {
    for (const binding of this.bindings.values()) {
      this.updateHeaderButton(binding);
    }
  }

  private updateHeaderButton(binding: WorkspaceBinding): void {
    const state = this.client.workspaceLayout(binding.info.id).get();
    binding.button.update(this.buildButtonDescriptor(binding.info, state));
  }

  private buildButtonDescriptor(
    info: TrackedWorkspaceInfo,
    layoutState: PluginWorkspaceLayoutState,
  ) {
    const activePreset = getActivePreset(this.settings);
    const presetName = activePreset?.name ?? "VS Code";
    const activeFile = extractActiveFileTab(layoutState);
    const activeFilePath =
      activeFile && typeof activeFile.params.path === "string" ? activeFile.params.path : null;

    const items: PluginButtonMenuEntry[] = [];

    if (activeFilePath) {
      const lineSuffix =
        typeof activeFile?.params.lineStart === "number" ? `:${activeFile.params.lineStart}` : "";
      items.push({
        kind: "item",
        id: "open-current-file",
        title: `打开文件 ${basenameOf(activeFilePath)}${lineSuffix}`,
        icon: "FileCode2",
        behavior: {
          kind: "action",
          onPress: () =>
            this.openWorkspaceOrFocusedFile(info.id, info.directory, info.name, undefined, false),
        },
      });
    }

    items.push({
      kind: "item",
      id: "open-workspace",
      title: `在 ${presetName} 中打开工作区`,
      icon: "FolderOpen",
      behavior: {
        kind: "action",
        onPress: () =>
          this.openWorkspaceOrFocusedFile(info.id, info.directory, info.name, undefined, true),
      },
    });

    if (this.settings.presets.length > 0) {
      items.push({ kind: "separator", id: "sep-presets" });
      for (const preset of this.settings.presets) {
        const isDefault = preset.id === activePreset?.id;
        items.push({
          kind: "item",
          id: `preset:${preset.id}`,
          title: preset.name,
          icon: isDefault ? "Check" : preset.kind === "script" ? "Terminal" : "Code2",
          behavior: {
            kind: "action",
            onPress: async () => {
              if (!isDefault) {
                await this.patchSettings({ defaultPresetId: preset.id });
              }
              await this.openWorkspaceOrFocusedFile(
                info.id,
                info.directory,
                info.name,
                preset.id,
                !activeFilePath,
              );
            },
          },
        });
      }
    }

    items.push({ kind: "separator", id: "sep-controls" });

    items.push({
      kind: "item",
      id: "toggle-auto-redirect",
      title: this.settings.autoRedirectFileClicks
        ? "自动接管文件链接：开"
        : "自动接管文件链接：关",
      icon: this.settings.autoRedirectFileClicks ? "Zap" : "ZapOff",
      behavior: {
        kind: "action",
        onPress: async () => {
          await this.patchSettings({
            autoRedirectFileClicks: !this.settings.autoRedirectFileClicks,
          });
        },
      },
    });

    items.push({
      kind: "item",
      id: "open-settings",
      title: "配置外部打开...",
      icon: "Settings",
      behavior: {
        kind: "action",
        onPress: () => {
          this.client.openSettings("open-in");
        },
      },
    });

    return {
      title: "外部打开",
      label: "打开",
      icon: "ExternalLink",
      behavior: {
        kind: "menu" as const,
        items,
      },
    };
  }

  private handleLayoutChange(binding: WorkspaceBinding): void {
    const layout = this.client.workspaceLayout(binding.info.id);
    const state = layout.get();

    // Keep header menu in sync with focused file tab.
    this.updateHeaderButton(binding);

    const focusedTab = state.focusedTabId
      ? state.tabs.find((t) => t.id === state.focusedTabId) ?? null
      : null;
    if (focusedTab && focusedTab.panelId !== "paseo/file") {
      binding.lastNonFileTabId = focusedTab.id;
    }

    const explorerPane = state.panes.find((p) => p.kind === "explorer");
    const explorerActiveTab = explorerPane?.activeTabId
      ? state.tabs.find((t) => t.id === explorerPane.activeTabId) ?? null
      : null;

    // Identify if a paseo/file tab was newly opened, retargeted (new path/line), or newly focused.
    let triggeredTab: PluginLayoutTab | null = null;
    const candidateTabs = [focusedTab, explorerActiveTab].filter(
      (t): t is PluginLayoutTab => t !== null && t.panelId === "paseo/file",
    );

    const prevFocusedId = binding.lastFocusedTabId;
    const prevExplorerId = binding.lastExplorerActiveTabId;
    binding.lastFocusedTabId = state.focusedTabId;
    binding.lastExplorerActiveTabId = explorerPane?.activeTabId ?? null;

    const currentFileTabIds = new Set<string>();
    for (const tab of state.tabs) {
      if (tab.panelId === "paseo/file") {
        currentFileTabIds.add(tab.id);
      }
    }

    for (const tab of candidateTabs) {
      const sig = fileTabSignature(tab);
      const prevSig = binding.knownFileTabSigs.get(tab.id);
      const isNewOrRetargeted = prevSig === undefined || prevSig !== sig;
      const isNewlyFocused =
        (tab.id === focusedTab?.id && tab.id !== prevFocusedId) ||
        (tab.id === explorerActiveTab?.id && tab.id !== prevExplorerId);

      if (isNewOrRetargeted || isNewlyFocused) {
        triggeredTab = tab;
        break;
      }
    }

    // Refresh known signatures after diffing.
    for (const oldId of Array.from(binding.knownFileTabSigs.keys())) {
      if (!currentFileTabIds.has(oldId)) {
        binding.knownFileTabSigs.delete(oldId);
      }
    }
    for (const tab of state.tabs) {
      if (tab.panelId === "paseo/file") {
        binding.knownFileTabSigs.set(tab.id, fileTabSignature(tab));
      }
    }

    if (!triggeredTab || !this.settings.autoRedirectFileClicks) {
      return;
    }

    const filePath = typeof triggeredTab.params.path === "string" ? triggeredTab.params.path : "";
    if (!filePath) return;

    const dedupKey = `${triggeredTab.id}:${fileTabSignature(triggeredTab)}`;
    const now = Date.now();
    if (binding.lastTriggeredKey === dedupKey && now - binding.lastTriggeredAt < DEDUP_WINDOW_MS) {
      return;
    }
    binding.lastTriggeredKey = dedupKey;
    binding.lastTriggeredAt = now;

    const lineStart =
      typeof triggeredTab.params.lineStart === "number" ? triggeredTab.params.lineStart : undefined;
    const lineEnd =
      typeof triggeredTab.params.lineEnd === "number" ? triggeredTab.params.lineEnd : undefined;
    const tabIdToClose = triggeredTab.id;
    const tabModified = triggeredTab.modified;
    const restoreTabId = binding.lastNonFileTabId;

    // Close the temporary Paseo file tab immediately instead of waiting for the RPC
    // round-trip so the flash is minimized and focus returns to the chat right away.
    if (this.settings.closeRedirectedTab && !tabModified) {
      layout.close(tabIdToClose);
      if (restoreTabId) {
        layout.focus(restoreTabId);
      }
    }

    void this.invokeOpen({
      action: "open_file",
      workspaceId: binding.info.id,
      workspaceDir: binding.info.directory,
      workspaceName: binding.info.name,
      filePath,
      lineStart,
      lineEnd,
    }).catch((err) => {
      console.error("[paseo-open-in] auto-redirect failed:", err);
    });
  }
}
