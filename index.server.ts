import type { PluginServerContext } from "@getpaseo/plugin/server";
import { previewRpc, statusRpc, syncRpc } from "./shared/rpc";
import { modelSyncSettings, targetFor, type ModelSyncPreferences, type SyncProvider } from "./shared/settings";
import { createAutoSync } from "./server/auto-sync";
import { withLocalPaseo } from "./server/connection";
import { readCurrentModels } from "./server/current";
import { buildPreview, createOperationQueue, executeSync } from "./server/engine";
import {
  buildInvalidStatus,
  buildStatus,
  createRuntimeOwnership,
  paseoHome,
  readRuntimeSource,
  runtimeDependencies,
  sourcePaths,
} from "./server/runtime";

const INVALID_SETTINGS_ERROR = "同步设置无效，请重新加载或重置设置";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(modelSyncSettings);
  const ownership = createRuntimeOwnership();
  const queue = createOperationQueue();
  let stopped = false;

  async function readPreferences(): Promise<ModelSyncPreferences> {
    try {
      const state = await settings.read();
      if (state.status === "ready") return state.values;
    } catch {
      // Settings backend errors can include the invalid preference values.
      throw new Error(INVALID_SETTINGS_ERROR);
    }
    throw new Error(INVALID_SETTINGS_ERROR);
  }

  async function isManualWriteAllowed(
    preferences: ModelSyncPreferences,
    provider: SyncProvider,
  ): Promise<boolean> {
    if (stopped) return false;
    try {
      const latest = await readPreferences();
      return (
        latest[provider] &&
        latest.dryRun === preferences.dryRun &&
        targetFor(latest, provider) === targetFor(preferences, provider)
      );
    } catch {
      return false;
    }
  }

  const auto = createAutoSync({
    readPreferences,
    readSource: readRuntimeSource,
    paths: sourcePaths,
    execute: (provider, source, preferences, current) =>
      queue.run(async () => {
        if (!await current()) return { status: "skipped", provider, reason: "已取消" };
        return withLocalPaseo(paseoHome(), async (paseo) => {
          const result = await executeSync(
            {
              ...runtimeDependencies(paseo, preferences, ownership),
              readSource: async () => source,
              canWrite: current,
            },
            { provider },
          );
          return result.results[0]!;
        });
      }),
  });

  let settingsGeneration = 0;
  const unsubscribe = settings.subscribe((state) => {
    settingsGeneration++;
    auto.configure(state.status === "ready" ? state.values : null);
  });

  const initialGeneration = settingsGeneration;
  void readPreferences()
    .then((preferences) => {
      if (!stopped && settingsGeneration === initialGeneration) auto.configure(preferences);
    })
    .catch(() => auto.configure(null));

  server.handle(statusRpc, async () => {
    let status;
    try {
      status = buildStatus(await readPreferences());
    } catch {
      status = buildInvalidStatus(INVALID_SETTINGS_ERROR);
    }
    return {
      ...status,
      providers: status.providers.map((provider) => ({
        ...provider,
        runtime: auto.status(provider.provider),
      })),
    };
  });

  server.handle(previewRpc, async (input, { paseo }) =>
    queue.run(async () => {
      const deps = runtimeDependencies(paseo, await readPreferences(), ownership);
      const result = await buildPreview({
        preferences: deps.preferences,
        readSource: deps.readSource,
        readCurrent: async (provider, target) => readCurrentModels(await deps.readConfig(), provider, target),
        readOwned: (provider, target) => ownership.read(provider, target),
      }, input);
      for (const item of result.results) {
        auto.record(item.provider, item.status === "ok" ? { ...item, written: false } : item, true);
      }
      return result;
    }),
  );

  server.handle(syncRpc, async (input, { paseo }) =>
    queue.run(async () => {
      // Settings are read inside the shared queue, so an earlier toggle cannot leave stale writes queued.
      const preferences = await readPreferences();
      const deps = runtimeDependencies(paseo, preferences, ownership);
      const fingerprints = new Map<SyncProvider, string>();
      const result = await executeSync(
        {
          ...deps,
          readSource: async (provider) => {
            const source = await deps.readSource(provider);
            if (source.ok) fingerprints.set(provider, JSON.stringify(source.models));
            return source;
          },
          canWrite: (provider) => isManualWriteAllowed(preferences, provider),
        },
        input,
      );
      for (const item of result.results) {
        auto.record(item.provider, item, result.dryRun, fingerprints.get(item.provider));
      }
      return result;
    }),
  );

  return async () => {
    stopped = true;
    unsubscribe();
    await auto.dispose();
  };
}
