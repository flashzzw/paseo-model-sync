import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  clearOverrideRpc,
  previewRpc,
  refreshRpc,
  statusRpc,
  statusSubscription,
  syncRpc,
} from "./shared/rpc";
import { modelSyncSettings } from "./shared/settings";
import { withLocalPaseo } from "./server/connection";
import { createSyncCoordinator, paseoHome } from "./server/coordinator";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(modelSyncSettings);

  const coordinator = createSyncCoordinator({
    readSettings: async () => {
      const state = await settings.read();
      return state.status === "ready" ? { status: "ready", values: state.values } : { status: "error" };
    },
    subscribeSettings: (listener) =>
      settings.subscribe((state) => {
        listener(state.status === "ready" ? { status: "ready", values: state.values } : { status: "error" });
      }),
    withBackgroundPaseo: (work) => withLocalPaseo(paseoHome(), work),
  });

  coordinator.start();

  server.handle(statusRpc, (_input, { paseo }) => coordinator.status(paseo));
  server.handle(statusSubscription, (_input, { paseo, push, signal }) => {
    coordinator.subscribe(paseo, push, signal);
  });
  server.handle(previewRpc, (input, { paseo }) => coordinator.preview(paseo, input));
  server.handle(syncRpc, (input, { paseo }) => coordinator.sync(paseo, input));
  server.handle(refreshRpc, (input, { paseo }) => coordinator.refresh(paseo, input));
  server.handle(clearOverrideRpc, (input, { paseo }) => coordinator.clearOverride(paseo, input));

  return () => coordinator.dispose();
}
