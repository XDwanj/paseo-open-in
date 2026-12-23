import type { PluginClientContext } from "@getpaseo/plugin/client";
import { OpenInSettingsScreen } from "./client/settings-screen";
import { OpenInWorkspaceController } from "./client/workspace-controller";

export default function contribute(client: PluginClientContext) {
  const controller = new OpenInWorkspaceController(client);
  controller.start();

  const stopSettings = client.addSettingsScreen({
    id: "open-in",
    title: "Open In",
    icon: "ExternalLink",
    Component: OpenInSettingsScreen,
  });

  const stopOpenAction = client.addAction({
    id: "open",
    title: "Open in VS Code / Custom Script",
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
    title: "Open Workspace in VS Code / Custom Script",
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
    title: "Toggle Auto-Open File Links",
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
    keywords: ["vscode", "editor", "open", "script", "code"],
  });

  const stopCmdOpenWs = client.addCommandCenterItem({
    id: "open-workspace",
    action: "open.workspace",
    keywords: ["vscode", "workspace", "folder", "open"],
  });

  const stopCmdToggle = client.addCommandCenterItem({
    id: "toggle-auto-redirect",
    action: "toggle.auto",
    keywords: ["vscode", "auto", "redirect", "file", "link"],
  });

  const stopCmdSettings = client.addCommandCenterItem({
    id: "open-settings",
    title: "Open In Settings",
    icon: "Settings",
    keywords: ["vscode", "open", "script", "settings"],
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
