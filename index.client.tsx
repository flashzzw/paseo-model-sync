import type { PluginClientContext } from "@getpaseo/plugin/client";
import { messages } from "./client/messages";
import { ModelSyncSettings } from "./client/settings";

export default function contribute(client: PluginClientContext) {
  return client.addSettingsScreen({
    id: "preferences",
    title: messages.message("screen.title"),
    icon: "RefreshCw",
    Component: ModelSyncSettings,
  });
}
