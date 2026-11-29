import type { PluginServerContext } from "@getpaseo/plugin/server";
import { previewRpc, statusRpc, syncRpc } from "./shared/rpc";
import { modelSyncSettings } from "./shared/settings";
import { readCurrentModels } from "./server/current";
import { buildPreview } from "./server/preview";
import { createRuntimeOwnership, paseoHome, readRuntimeSource, runtimeDependencies, sourcePaths } from "./server/runtime";
import { buildStatus } from "./server/status";
import { runSync, serialized } from "./server/sync";
import { createAutoSync } from "./server/auto-sync";
import { withLocalPaseo } from "./server/connection";
import { targetFor, type ModelSyncPreferences, type SyncProvider } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(modelSyncSettings);
  const ownership = createRuntimeOwnership();
  let stopped = false;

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

  const auto = createAutoSync({
    readPreferences,
    readSource: readRuntimeSource,
    paths: sourcePaths,
    execute: async (provider, source, preferences, current) => {
      if (!await current()) return { status: "skipped", provider, reason: "已取消" };
      return withLocalPaseo(paseoHome(), async (paseo) => {
        const result = await runSync(async () => ({
          ...runtimeDependencies(paseo, preferences, ownership),
          readSource: async () => source,
          canWrite: current,
        }), { provider });
        return result.results[0]!;
      });
    },
  });
  let settingsGeneration = 0;
  const unsubscribe = settings.subscribe((state) => {
    settingsGeneration++;
    auto.configure(state.status === "ready" ? state.values : null);
  });
  const initialGeneration = settingsGeneration;
  void readPreferences().then((preferences) => {
    if (!stopped && settingsGeneration === initialGeneration) auto.configure(preferences);
  }).catch(() => auto.configure(null));

  const current = async (preferences: ModelSyncPreferences, provider: SyncProvider) => {
    if (stopped) return false;
    try {
      const latest = await readPreferences();
      return latest[provider] && latest.dryRun === preferences.dryRun &&
        targetFor(latest, provider) === targetFor(preferences, provider);
    } catch { return false; }
  };

  server.handle(statusRpc, async () => {
    const status = buildStatus(await readPreferences());
    return { ...status, providers: status.providers.map((provider) => ({ ...provider, runtime: auto.status(provider.provider) })) };
  });

  server.handle(previewRpc, async (input, { paseo }) => {
    return serialized(async () => {
      const deps = runtimeDependencies(paseo, await readPreferences(), ownership);
      const result = await buildPreview({
        preferences: deps.preferences,
        readSource: deps.readSource,
        readCurrent: async (provider, target) => readCurrentModels(await deps.readConfig(), provider, target),
        readOwned: (provider, target) => ownership.read(provider, target),
      }, input);
      for (const item of result.results) auto.record(item.provider, item.status === "ok" ? { ...item, written: false } : item, true);
      return result;
    });
  });

  server.handle(syncRpc, async (input, { paseo }) => {
    // Settings are read inside the shared queue, so an earlier toggle cannot leave stale writes queued.
    const result = await runSync(async () => {
      const preferences = await readPreferences();
      const deps = runtimeDependencies(paseo, preferences, ownership);
      return { ...deps, canWrite: (provider: SyncProvider) => current(preferences, provider) };
    }, input);
    for (const item of result.results) auto.record(item.provider, item, result.dryRun);
    return result;
  });

  return async () => {
    stopped = true;
    unsubscribe();
    await auto.dispose();
  };
}
