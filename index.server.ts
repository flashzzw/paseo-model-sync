import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { previewRpc, statusRpc, syncRpc } from "./shared/rpc";
import { modelSyncSettings, providerPreferenceKey, type ModelSyncPreferences, type SyncProvider } from "./shared/settings";
import { createAutoSync } from "./server/auto-sync";
import { withLocalPaseo } from "./server/connection";
import { buildPreview, createOperationQueue, executeSync, type SyncDependencies } from "./server/engine";
import { sourceStamp, unrefTimer } from "./server/file-monitor";
import { paseoHome, PLUGIN_VERSION, readRuntime, type RuntimeProvider } from "./server/runtime";

const INVALID_SETTINGS_ERROR = "同步设置无效，请重新加载或重置设置";
const AUTO_DISCOVERY_ERROR = "自动同步无法读取本机 Paseo provider 配置，稍后将重试";
const PROVIDER_REFRESH_MS = 30_000;
const PROVIDER_REFRESH_RETRY_MS = [1000, 3000, 10_000] as const;

type Paseo = PluginHandlerContext["paseo"];
type Runtime = Awaited<ReturnType<typeof readRuntime>>;

async function sourceVersion(provider: RuntimeProvider): Promise<string> {
  const paths = await provider.paths();
  return JSON.stringify([provider.sourceKey, paths, await sourceStamp(paths)]);
}

function runtimeDependencies(paseo: Paseo, runtime: Runtime, preferences: ModelSyncPreferences): SyncDependencies {
  return {
    preferences,
    providers: runtime.providers,
    readSource: async (provider) => runtime.providers.get(provider)!.read(),
    readConfig: async () => runtime.config,
    patchConfig: async (patch) => (await paseo.config.patch(patch)).config,
  };
}

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(modelSyncSettings);
  const queue = createOperationQueue();
  let stopped = false;
  let settingsGeneration = 0;
  let automaticProviders = new Map<SyncProvider, RuntimeProvider>();
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshPending = Promise.resolve();
  let discoveryFailures = 0;

  async function readPreferences(): Promise<ModelSyncPreferences> {
    try {
      const state = await settings.read();
      if (state.status === "ready") return state.values;
    } catch {
      // Settings backend errors can include preference values.
    }
    throw new Error(INVALID_SETTINGS_ERROR);
  }

  const auto = createAutoSync({
    readPreferences,
    readSource: async (provider) => automaticProviders.get(provider)?.read() ?? { ok: false, error: "Provider 来源已变更" },
    paths: async (provider) => automaticProviders.get(provider)?.paths() ?? [],
    execute: (provider, source, preferences, current) => {
      const expected = automaticProviders.get(provider);
      const skipped = { status: "skipped", provider, reason: "设置或源文件已变更，已取消本次同步" } as const;
      return queue.run(async () => {
        if (!expected || !await current()) return skipped;
        return withLocalPaseo(paseoHome(), async (paseo) => {
          const runtime = await readRuntime(paseo, preferences);
          const actual = runtime.providers.get(provider);
          if (!actual?.enabled || actual.sourceKey !== expected.sourceKey) return skipped;
          const result = await executeSync({
            ...runtimeDependencies(paseo, runtime, preferences),
            readSource: async () => source,
            canWrite: async () => {
              if (!await current()) return false;
              const latest = (await readRuntime(paseo, preferences)).providers.get(provider);
              return Boolean(latest?.enabled && latest.sourceKey === expected.sourceKey && await current());
            },
          }, { provider });
          return result.results[0]!;
        });
      });
    },
  });

  function queueProviderRefresh(preferences: ModelSyncPreferences, generation: number) {
    refreshPending = refreshPending.then(async () => {
      const current = () => !stopped && generation === settingsGeneration;
      if (!current()) return;
      try {
        const runtime = await withLocalPaseo(paseoHome(), (paseo) => readRuntime(paseo, preferences));
        if (!current()) return;
        discoveryFailures = 0;
        automaticProviders = runtime.providers;
        auto.configure(preferences, new Map([...automaticProviders].map(([id, provider]) => [id, {
          kind: provider.status.kind,
          enabled: provider.enabled,
          sourceKey: provider.sourceKey,
        }])));
      } catch {
        if (current()) discoveryFailures++;
      } finally {
        if (current()) {
          // During a daemon start the plugin can run before the daemon can accept its local connection.
          const delay = PROVIDER_REFRESH_RETRY_MS[discoveryFailures - 1] ?? PROVIDER_REFRESH_MS;
          refreshTimer = setTimeout(() => queueProviderRefresh(preferences, generation), delay);
          unrefTimer(refreshTimer);
        }
      }
    });
  }

  function configure(preferences: ModelSyncPreferences | null) {
    settingsGeneration++;
    clearTimeout(refreshTimer);
    discoveryFailures = 0;
    auto.configure(null);
    automaticProviders.clear();
    if (preferences?.autoSync) queueProviderRefresh(preferences, settingsGeneration);
  }

  const unsubscribe = settings.subscribe((state) => configure(state.status === "ready" ? state.values : null));
  const initialGeneration = settingsGeneration;
  void readPreferences().then((preferences) => {
    if (!stopped && settingsGeneration === initialGeneration) configure(preferences);
  }).catch(() => undefined);

  server.handle(statusRpc, async (_input, { paseo }) => {
    const preferences = await readPreferences().catch(() => null);
    const { providers } = await readRuntime(paseo, preferences);
    return {
      version: PLUGIN_VERSION,
      dryRun: preferences?.dryRun ?? true,
      autoSync: preferences?.autoSync ?? false,
      ...(!preferences ? { settingsError: INVALID_SETTINGS_ERROR } : {}),
      providers: await Promise.all([...providers.values()].map(async (provider) => {
        const status = auto.status(provider.status.provider);
        return {
          ...provider.status,
          runtime: {
            ...status,
            ...(discoveryFailures > 0 && provider.enabled ? { phase: "error" as const, error: AUTO_DISCOVERY_ERROR } : {}),
            sources: await provider.paths(),
          },
        };
      })),
    };
  });

  server.handle(previewRpc, async (input, { paseo }) =>
    queue.run(async () => {
      const preferences = await readPreferences();
      const runtime = await readRuntime(paseo, preferences);
      const result = await buildPreview(runtimeDependencies(paseo, runtime, preferences), input);
      for (const item of result.results) {
        auto.record(item.provider, item.status === "ok" ? { ...item, written: false } : item, true);
      }
      return result;
    }),
  );

  server.handle(syncRpc, async (input, { paseo }) =>
    queue.run(async () => {
      const preferences = await readPreferences();
      const runtime = await readRuntime(paseo, preferences);
      const versions = new Map<SyncProvider, string>();
      const fingerprints = new Map<SyncProvider, string>();
      const result = await executeSync({
        ...runtimeDependencies(paseo, runtime, preferences),
        readSource: async (provider) => {
          const target = runtime.providers.get(provider)!;
          if (!preferences.dryRun) versions.set(provider, await sourceVersion(target));
          const source = await target.read();
          if (source.ok) fingerprints.set(provider, JSON.stringify(source.models));
          return source;
        },
        canWrite: async (provider) => {
          if (stopped) return false;
          const kind = runtime.providers.get(provider)!.status.kind;
          const key = providerPreferenceKey(preferences, provider, kind);
          const latest = await readPreferences();
          if (key !== providerPreferenceKey(latest, provider, kind)) return false;
          const actual = (await readRuntime(paseo, latest)).providers.get(provider);
          return Boolean(actual?.enabled && versions.get(provider) === await sourceVersion(actual) &&
            key === providerPreferenceKey(await readPreferences(), provider, kind) && !stopped);
        },
      }, input);
      for (const item of result.results) {
        auto.record(item.provider, item, result.dryRun, fingerprints.get(item.provider));
      }
      return result;
    }),
  );

  return async () => {
    stopped = true;
    clearTimeout(refreshTimer);
    unsubscribe();
    await Promise.all([auto.dispose(), refreshPending]);
  };
}
