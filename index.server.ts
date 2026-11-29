import type { PluginServerContext } from "@getpaseo/plugin/server";
import { previewRpc, statusRpc, syncRpc } from "./shared/rpc";
import { modelSyncSettings } from "./shared/settings";
import { readCurrentModels } from "./server/current";
import { buildPreview } from "./server/preview";
import { createRuntimeOwnership, runtimeDependencies } from "./server/runtime";
import { buildStatus } from "./server/status";
import { runSync, serialized } from "./server/sync";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(modelSyncSettings);
  const ownership = createRuntimeOwnership();

  async function readPreferences() {
    try {
      const state = await settings.read();
      if (state.status === "ready") return state.values;
    } catch {
      // Settings backend errors can include the invalid preference values.
      throw new Error("model-sync settings are invalid");
    }
    throw new Error("model-sync settings are invalid");
  }

  server.handle(statusRpc, async () => buildStatus(await readPreferences()));

  server.handle(previewRpc, async (input, { paseo }) => {
    const deps = runtimeDependencies(paseo, await readPreferences(), ownership);
    return serialized(() => buildPreview({
      preferences: deps.preferences,
      readSource: deps.readSource,
      readCurrent: async (provider, target) => readCurrentModels(await deps.readConfig(), provider, target),
      readOwned: (provider, target) => ownership.read(provider, target),
    }, input));
  });

  server.handle(syncRpc, async (input, { paseo }) => {
    return runSync(runtimeDependencies(paseo, await readPreferences(), ownership), input);
  });

  return () => {};
}
