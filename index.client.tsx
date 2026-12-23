import type { PluginClientContext } from "@getpaseo/plugin/client";
import { OpenInSettingsScreen } from "./client/settings-screen";
import { OpenInWorkspaceController } from "./client/workspace-controller";

export default function contribute(client: PluginClientContext) {
  const controller = new OpenInWorkspaceController(client);
  controller.start();

  const stopSettings = client.addSettingsScreen({
    id: "open-in",
    title: "外部打开",
    icon: "ExternalLink",
    Component: OpenInSettingsScreen,
  });

  const stopOpenAction = client.addAction({
    id: "open",
    title: "用外部工具打开（VS Code / 自定义脚本）",
    icon: "ExternalLink",
    context: "workspace",
    async run({ workspace }) {
      await controller.openWorkspaceOrFocusedFile(
        workspace.id,
        workspace.directory,
        workspace.title ?? workspace.name,
        undefined,
        false,
      );
    },
  });

  const stopOpenWorkspaceAction = client.addAction({
    id: "open.workspace",
    title: "用外部工具打开当前工作区",
    icon: "FolderOpen",
    context: "workspace",
    async run({ workspace }) {
      await controller.openWorkspaceOrFocusedFile(
        workspace.id,
        workspace.directory,
        workspace.title ?? workspace.name,
        undefined,
        true,
      );
    },
  });

  const stopToggleAction = client.addAction({
    id: "toggle.auto",
    title: "切换自动接管文件链接点击",
    icon: "Zap",
    context: "global",
    async run() {
      const current = controller.getSettings();
      await controller.patchSettings({
        autoRedirectFileClicks: !current.autoRedirectFileClicks,
      });
    },
  });

  const stopKeyOpen = client.addKeybinding({
    action: "open",
    combo: "Mod+Shift+O",
  });

  const stopKeyToggle = client.addKeybinding({
    action: "toggle.auto",
    combo: "Mod+Alt+O",
  });

  const stopCmdOpen = client.addCommandCenterItem({
    id: "open-current",
    action: "open",
    keywords: ["vscode", "editor", "open", "script", "code", "外部打开", "打开"],
  });

  const stopCmdOpenWs = client.addCommandCenterItem({
    id: "open-workspace",
    action: "open.workspace",
    keywords: ["vscode", "workspace", "folder", "open", "工作区", "打开"],
  });

  const stopCmdToggle = client.addCommandCenterItem({
    id: "toggle-auto-redirect",
    action: "toggle.auto",
    keywords: ["vscode", "auto", "redirect", "file", "link", "自动接管", "链接"],
  });

  const stopCmdSettings = client.addCommandCenterItem({
    id: "open-settings",
    title: "外部打开设置",
    icon: "Settings",
    keywords: ["vscode", "open", "script", "settings", "外部打开", "设置"],
    context: "global",
    onSelect({ openSettings }) {
      openSettings("open-in");
    },
  });

  return () => {
    stopCmdSettings();
    stopCmdToggle();
    stopCmdOpenWs();
    stopCmdOpen();
    stopKeyToggle();
    stopKeyOpen();
    stopToggleAction();
    stopOpenWorkspaceAction();
    stopOpenAction();
    stopSettings();
    controller.dispose();
  };
}
