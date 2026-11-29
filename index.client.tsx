import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ModelSyncSettings } from "./client/settings";

export default function contribute(client: PluginClientContext) {
  return client.addSettingsScreen({
    id: "preferences",
    title: "同步设置",
    icon: "RefreshCw",
    Component: ModelSyncSettings,
  });
}
