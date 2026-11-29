import type { RpcOutput } from "@getpaseo/plugin";
import type { ModelSourceResult } from "../shared/model";
import type { ProviderRuntimeStatus, syncRpc } from "../shared/rpc";
import { SYNC_PROVIDERS, targetFor, type ModelSyncPreferences, type SyncProvider } from "../shared/settings";
import { sourceStamp, watchSourceFiles } from "./file-monitor";

type Source = Extract<ModelSourceResult, { ok: true }>;
type Result = RpcOutput<typeof syncRpc>["results"][number];
export interface AutoSyncDependencies {
  readPreferences(): Promise<ModelSyncPreferences>;
  readSource(provider: SyncProvider): Promise<ModelSourceResult>;
  paths(provider: SyncProvider): string[];
  execute(provider: SyncProvider, source: Source, preferences: ModelSyncPreferences, current: () => Promise<boolean>): Promise<Result>;
  watch?: typeof watchSourceFiles;
  stamp?: typeof sourceStamp;
  now?: () => Date;
}

function preferenceKey(preferences: ModelSyncPreferences, provider: SyncProvider): string {
  return JSON.stringify([preferences.autoSync, preferences[provider], preferences.dryRun, targetFor(preferences, provider)]);
}

/** Owns detection, coalescing, retries and cancellation; only execute may perform a write. */
export function createAutoSync(deps: AutoSyncDependencies) {
  const stamp = deps.stamp ?? sourceStamp;
  const timestamp = () => (deps.now?.() ?? new Date()).toISOString();
  const states = new Map(SYNC_PROVIDERS.map((provider) => [provider, {
    status: { phase: "idle", sources: deps.paths(provider) } as ProviderRuntimeStatus,
    generation: 0,
    key: "",
    enabled: false,
    fingerprint: "",
    attempts: 0,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    stop: undefined as (() => void) | undefined,
    running: undefined as Promise<void> | undefined,
  }]));
  let disposed = false;

  function schedule(provider: SyncProvider, delay = 1000, resetRetry = true) {
    const state = states.get(provider)!;
    if (disposed || !state.enabled) return;
    state.generation++;
    if (resetRetry) state.attempts = 0;
    clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.timer = undefined;
      const previous = state.running ?? Promise.resolve();
      const generation = state.generation;
      const run = previous.then(() => check(provider, generation));
      state.running = run;
      void run.finally(() => { if (state.running === run) state.running = undefined; });
    }, delay);
    state.timer.unref();
  }

  async function check(provider: SyncProvider, generation: number) {
    const state = states.get(provider)!;
    const active = () => !disposed && state.enabled && state.generation === generation;
    if (!active()) return;
    state.status = { ...state.status, phase: "checking", error: undefined };
    try {
      const preferences = await deps.readPreferences();
      if (!active() || preferenceKey(preferences, provider) !== state.key) return;
      const before = await stamp(deps.paths(provider));
      const source = await deps.readSource(provider);
      // A short second sample also covers editors that truncate and rewrite in place.
      await new Promise<void>((resolve) => setTimeout(resolve, 250));
      if (!active()) return;
      if (before !== await stamp(deps.paths(provider))) {
        state.status.phase = "waiting";
        schedule(provider);
        return;
      }
      state.status.lastCheckedAt = timestamp();
      if (!source.ok) {
        fail(provider, source.error);
        return;
      }
      if (source.models.length === 0) {
        state.status = { ...state.status, phase: "paused", error: "源模型列表为空，自动同步已暂停；请先手动预览确认" };
        return;
      }
      const fingerprint = JSON.stringify(source.models);
      if (fingerprint === state.fingerprint) {
        state.status.phase = preferences.dryRun ? "preview" : "synced";
        return;
      }
      const current = async () => active() &&
        preferenceKey(await deps.readPreferences(), provider) === state.key &&
        before === await stamp(deps.paths(provider)) && active();
      // A failed/cancelled execution may already have changed config or ownership. The earlier
      // successful source must not suppress recovery if the user restores that source later.
      state.fingerprint = "";
      const result = await deps.execute(provider, source, preferences, current);
      if (!active()) return;
      if (result.status === "error") {
        fail(provider, result.error);
      } else if (result.status === "ok") {
        state.attempts = 0;
        state.fingerprint = fingerprint;
        state.status = {
          ...state.status, phase: preferences.dryRun ? "preview" : "synced", summary: result.summary,
          error: undefined, ...(!preferences.dryRun ? { lastSyncedAt: timestamp() } : {}),
        };
      } else {
        state.status.phase = "waiting";
        schedule(provider);
      }
    } catch {
      if (active()) fail(provider, "自动同步失败，将重试；请检查源文件和本机 Paseo 连接");
    }
  }

  function fail(provider: SyncProvider, error: string) {
    const state = states.get(provider)!;
    state.fingerprint = "";
    state.status = { ...state.status, phase: "error", error, lastCheckedAt: timestamp() };
    const delay = [1000, 3000, 10_000][state.attempts++];
    if (delay !== undefined) schedule(provider, delay, false);
  }

  return {
    configure(preferences: ModelSyncPreferences | null) {
      if (disposed) return;
      for (const provider of SYNC_PROVIDERS) {
        const state = states.get(provider)!;
        const key = preferences ? preferenceKey(preferences, provider) : "invalid";
        if (state.key === key) continue;
        state.generation++;
        state.key = key;
        state.fingerprint = "";
        state.enabled = !!preferences?.autoSync && !!preferences[provider];
        clearTimeout(state.timer);
        state.stop?.();
        state.stop = undefined;
        state.status = { ...state.status, phase: state.enabled ? "waiting" : "idle", error: undefined, summary: undefined };
        if (state.enabled) {
          state.stop = (deps.watch ?? watchSourceFiles)(deps.paths(provider), () => schedule(provider));
          schedule(provider);
        }
      }
    },
    status(provider: SyncProvider): ProviderRuntimeStatus {
      return { ...states.get(provider)!.status, sources: [...deps.paths(provider)] };
    },
    record(provider: SyncProvider, result: Result, dryRun: boolean) {
      const state = states.get(provider)!;
      if (!dryRun) state.fingerprint = "";
      if (result.status === "skipped") return;
      state.status = result.status === "error"
        ? { ...state.status, phase: "error", error: result.error, lastCheckedAt: timestamp() }
        : { ...state.status, phase: dryRun ? "preview" : "synced", error: undefined, summary: result.summary,
          lastCheckedAt: timestamp(), ...(!dryRun ? { lastSyncedAt: timestamp() } : {}) };
    },
    async dispose() {
      disposed = true;
      for (const state of states.values()) {
        state.generation++;
        clearTimeout(state.timer);
        state.stop?.();
      }
      await Promise.allSettled([...states.values()].map((state) => state.running));
    },
  };
}
