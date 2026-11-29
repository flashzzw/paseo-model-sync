import type { PluginServerContext } from "@getpaseo/plugin/server";
import { statusRpc } from "./shared/rpc";
import { modelSyncSettings } from "./shared/settings";
import { buildStatus } from "./server/status";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(modelSyncSettings);

  server.handle(statusRpc, async () => {
    const state = await settings.read();
    if (state.status !== "ready") {
      throw new Error(`model-sync settings are invalid: ${state.error}`);
    }
    return buildStatus(state.values);
  });

  return () => {};
}
