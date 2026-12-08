import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ComposerSessionDefaults } from "./client/composer-defaults";
import { messages } from "./client/messages";
import { ModelSyncSettings } from "./client/settings";

export default function contribute(client: PluginClientContext) {
  const removeSettings = client.addSettingsScreen({
    id: "preferences",
    title: messages.message("screen.title"),
    icon: "RefreshCw",
    Component: ModelSyncSettings,
  });
  const removeComposerDefaults = client.addComposerItem({
    id: "session-defaults",
    Component: ComposerSessionDefaults,
  });
  return () => {
    removeComposerDefaults();
    removeSettings();
  };
}
