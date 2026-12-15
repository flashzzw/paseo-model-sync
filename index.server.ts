import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  applyCatalogEditsRpc,
  clearOverrideRpc,
  modelsDevSearchRpc,
  previewRpc,
  refreshRpc,
  resolveCodexDirectCatalogRpc,
  resolveCodexDirectCatalogV2Rpc,
  statusRpc,
  statusSubscription,
  syncRpc,
} from "./shared/rpc";
import { modelSyncSettings } from "./shared/settings";
import { withLocalPaseo } from "./server/connection";
import {
  applyCodexDirectCatalog, refreshCodexDirectCatalog,
  resolveCodexDirectCatalog, resolveCodexDirectCatalogSettings,
} from "./server/codex-direct";
import { createSyncCoordinator, paseoHome } from "./server/coordinator";
import { createModelsDevService, defaultModelsDevCachePath } from "./server/models-dev";
import { createSessionDefaultsHook } from "./server/session-defaults";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(modelSyncSettings);

  const readSettings = async () => {
    const state = await settings.read();
    return state.status === "ready"
      ? ({ status: "ready", values: state.values } as const)
      : ({ status: "error" } as const);
  };

  const coordinator = createSyncCoordinator({
    readSettings,
    subscribeSettings: (listener) =>
      settings.subscribe((state) => {
        listener(state.status === "ready" ? { status: "ready", values: state.values } : { status: "error" });
      }),
    withBackgroundPaseo: (work) => withLocalPaseo(paseoHome(), work),
    applyCodexDirectCatalog: () => applyCodexDirectCatalog(paseoHome()),
    refreshCodexDirectCatalog: () => refreshCodexDirectCatalog(paseoHome()),
  });

  const modelsDev = createModelsDevService({
    cachePath: defaultModelsDevCachePath(paseoHome()),
  });

  coordinator.start();

  const removeSessionHook = server.addHook(
    "agent.create.before",
    createSessionDefaultsHook({ readSettings }),
  );

  server.handle(statusRpc, (_input, { paseo }) => coordinator.status(paseo));
  server.handle(statusSubscription, (_input, { paseo, push, signal }) => {
    coordinator.subscribe(paseo, push, signal);
  });
  server.handle(previewRpc, (input, { paseo }) => coordinator.preview(paseo, input));
  server.handle(syncRpc, (input, { paseo }) => coordinator.sync(paseo, input));
  server.handle(refreshRpc, (input, { paseo }) => coordinator.refresh(paseo, input));
  server.handle(clearOverrideRpc, (input, { paseo }) => coordinator.clearOverride(paseo, input));
  server.handle(applyCatalogEditsRpc, (input, { paseo }) => coordinator.applyCatalogEdits(paseo, input));
  server.handle(resolveCodexDirectCatalogRpc, async ({ models }) => {
    const state = await readSettings();
    if (state.status !== "ready") throw new Error("Model Sync settings are unavailable.");
    return { models: resolveCodexDirectCatalog(models, state.values) };
  });
  server.handle(resolveCodexDirectCatalogV2Rpc, async ({ models }) => {
    const state = await readSettings();
    if (state.status !== "ready") throw new Error("Model Sync settings are unavailable.");
    return resolveCodexDirectCatalogSettings(models, state.values);
  });
  server.handle(modelsDevSearchRpc, (input) => modelsDev.search(input));

  return async () => {
    removeSessionHook();
    await coordinator.dispose();
  };
}
