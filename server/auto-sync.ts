import type { ModelSourceResult } from "../shared/model";
import type { ProviderRuntimeStatus, SyncProviderResult } from "../shared/rpc";
import {
  providerPreferenceKey,
  SYNC_PROVIDERS,
  syncEnabled,
  type ModelSyncPreferences,
  type SourceProvider,
  type SyncProvider,
} from "../shared/settings";
import { diffCounts } from "./diff";
import { sourceStamp, unrefTimer, watchSourceFiles } from "./file-monitor";

type ValidSource = Extract<ModelSourceResult, { ok: true }>;

const DEBOUNCE_MS = 1000;
const STABILITY_CHECK_MS = 250;
const RETRY_DELAYS_MS = [1000, 3000, 10_000] as const;

const EMPTY_SOURCE_PAUSED_ERROR = "源模型列表为空，已暂停自动同步；请先手动预览确认";
const AUTO_SYNC_FAILURE_ERROR = "自动同步执行失败，稍后将重试；请检查源文件和本机 Paseo 连接";

export interface AutoSyncDependencies {
  readPreferences(): Promise<ModelSyncPreferences>;
  readSource(provider: SyncProvider): Promise<ModelSourceResult>;
  paths(provider: SyncProvider): string[] | Promise<string[]>;
  execute(
    provider: SyncProvider,
    source: ValidSource,
    preferences: ModelSyncPreferences,
    current: () => Promise<boolean>,
  ): Promise<SyncProviderResult>;
  watch?: typeof watchSourceFiles;
  stamp?: typeof sourceStamp;
  now?: () => Date;
}

interface ProviderState {
  status: ProviderRuntimeStatus;
  generation: number;
  key: string;
  preferenceKey: string;
  kind: SourceProvider | undefined;
  enabled: boolean;
  fingerprint: string;
  attempts: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  cancelSleep: (() => void) | undefined;
  stop: (() => void) | undefined;
  running: Promise<void> | undefined;
}

export interface AutoSyncTarget {
  kind: SourceProvider;
  enabled: boolean;
  sourceKey: string;
}

function samePaths(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((path, i) => path === b[i]);
}

/** Owns detection, coalescing, retries and cancellation; only execute may perform a write. */
export function createAutoSync(deps: AutoSyncDependencies) {
  const stamp = deps.stamp ?? sourceStamp;
  const timestamp = () => (deps.now?.() ?? new Date()).toISOString();
  const states = new Map<SyncProvider, ProviderState>();
  let disposed = false;

  function stateFor(provider: SyncProvider): ProviderState {
    const existing = states.get(provider);
    if (existing) return existing;
    const state: ProviderState = {
      status: { phase: "idle", sources: [] },
      generation: 0,
      key: "",
      preferenceKey: "",
      kind: undefined,
      enabled: false,
      fingerprint: "",
      attempts: 0,
      timer: undefined,
      cancelSleep: undefined,
      stop: undefined,
      running: undefined,
    };
    states.set(provider, state);
    return state;
  }

  function setStatus(state: ProviderState, patch: Partial<ProviderRuntimeStatus>) {
    state.status = { ...state.status, ...patch };
  }

  function waitForStability(state: ProviderState): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const finish = (completed: boolean) => {
        clearTimeout(timer);
        if (state.cancelSleep === cancel) state.cancelSleep = undefined;
        resolve(completed);
      };
      const cancel = () => finish(false);
      const timer = setTimeout(() => finish(true), STABILITY_CHECK_MS);
      unrefTimer(timer);
      state.cancelSleep = cancel;
    });
  }

  function schedule(provider: SyncProvider, delay = DEBOUNCE_MS, resetRetry = true) {
    const state = states.get(provider)!;
    if (disposed || !state.enabled) return;
    state.generation++;
    if (resetRetry) state.attempts = 0;
    clearTimeout(state.timer);
    state.cancelSleep?.();
    state.timer = setTimeout(() => {
      state.timer = undefined;
      const previous = state.running ?? Promise.resolve();
      const generation = state.generation;
      const run = previous.then(() => check(provider, generation));
      state.running = run;
      void run.finally(() => {
        if (state.running === run) state.running = undefined;
      });
    }, delay);
    unrefTimer(state.timer);
  }

  async function check(provider: SyncProvider, generation: number) {
    const state = states.get(provider)!;
    const active = () => !disposed && state.enabled && state.generation === generation;
    const kind = state.kind;
    if (!kind || !active()) return;
    setStatus(state, { phase: "checking", error: undefined });
    try {
      const preferences = await deps.readPreferences();
      if (!active() || providerPreferenceKey(preferences, provider, kind) !== state.preferenceKey) return;
      const paths = await deps.paths(provider);
      if (!active()) return;
      if (!state.stop || !samePaths(paths, state.status.sources)) {
        state.stop?.();
        state.stop = (deps.watch ?? watchSourceFiles)(paths, () => schedule(provider));
        setStatus(state, { sources: paths });
      }
      const before = await stamp(paths);
      // config.toml may point to a different catalog while we are reading either file.
      const stable = async () => samePaths(paths, await deps.paths(provider)) && before === await stamp(paths);
      const source = await deps.readSource(provider);
      // A short second sample also covers editors that truncate and rewrite in place.
      const settled = await waitForStability(state);
      if (!settled || !active()) return;
      if (!await stable()) {
        setStatus(state, { phase: "waiting" });
        schedule(provider);
        return;
      }

      const checkedAt = timestamp();
      setStatus(state, { lastCheckedAt: checkedAt });
      if (!source.ok) {
        fail(provider, source.error, checkedAt);
        return;
      }
      if (source.models.length === 0) {
        setStatus(state, {
          phase: "paused",
          summary: undefined,
          counts: undefined,
          error: EMPTY_SOURCE_PAUSED_ERROR,
        });
        return;
      }

      const fingerprint = JSON.stringify(source.models);
      if (fingerprint === state.fingerprint) {
        setStatus(state, { phase: preferences.dryRun ? "preview" : "synced" });
        return;
      }

      const current = async () =>
        active() &&
        providerPreferenceKey(await deps.readPreferences(), provider, kind) === state.preferenceKey &&
        await stable() &&
        active();
      // A failed/cancelled execution may already have changed config. The earlier
      // successful source must not suppress recovery if the user restores that source later.
      state.fingerprint = "";
      const result = await deps.execute(provider, source, preferences, current);
      if (!active()) return;
      if (result.status === "error") {
        fail(provider, result.error);
      } else if (result.status === "ok") {
        state.attempts = 0;
        state.fingerprint = fingerprint;
        const syncedAt = timestamp();
        setStatus(state, {
          phase: preferences.dryRun ? "preview" : "synced",
          summary: result.summary,
          counts: diffCounts(result),
          error: undefined,
          ...(!preferences.dryRun ? { lastSyncedAt: syncedAt } : {}),
        });
      } else {
        // Skipped while still active means the file stamp changed mid-execution; recheck cleanly.
        setStatus(state, { phase: "waiting" });
        schedule(provider);
      }
    } catch {
      if (active()) fail(provider, AUTO_SYNC_FAILURE_ERROR);
    }
  }

  function fail(provider: SyncProvider, error: string, checkedAt = timestamp()) {
    const state = states.get(provider)!;
    state.fingerprint = "";
    setStatus(state, { phase: "error", error, lastCheckedAt: checkedAt });
    const delay = RETRY_DELAYS_MS[state.attempts++];
    if (delay !== undefined) schedule(provider, delay, false);
  }

  return {
    configure(preferences: ModelSyncPreferences | null, targets?: ReadonlyMap<SyncProvider, AutoSyncTarget>) {
      if (disposed) return;
      const configured = targets ?? new Map(preferences ? SYNC_PROVIDERS.map((kind) => [kind, {
        kind, enabled: syncEnabled(preferences, kind, kind), sourceKey: kind,
      }]) : []);
      for (const provider of new Set([...states.keys(), ...configured.keys()])) {
        const state = stateFor(provider);
        const target = configured.get(provider);
        const preferenceKey = preferences && target ? providerPreferenceKey(preferences, provider, target.kind) : "";
        const key = target ? JSON.stringify([preferenceKey, target.enabled, target.sourceKey]) : "";
        if (state.key === key) continue;
        state.generation++;
        state.key = key;
        state.preferenceKey = preferenceKey;
        state.kind = target?.kind;
        state.fingerprint = "";
        state.enabled = Boolean(preferences?.autoSync && target?.enabled);
        clearTimeout(state.timer);
        state.timer = undefined;
        state.cancelSleep?.();
        state.stop?.();
        state.stop = undefined;
        setStatus(state, {
          phase: state.enabled ? "waiting" : "idle",
          sources: [],
          error: undefined,
          summary: undefined,
          counts: undefined,
        });
        if (state.enabled) {
          schedule(provider);
        }
      }
    },

    status(provider: SyncProvider): ProviderRuntimeStatus {
      const status = states.get(provider)?.status ?? { phase: "idle", sources: [] };
      return {
        ...status,
        ...(status.counts ? { counts: { ...status.counts } } : {}),
        sources: [...status.sources],
      };
    },

    record(
      provider: SyncProvider,
      result: SyncProviderResult,
      dryRun: boolean,
      sourceFingerprint?: string,
    ) {
      const state = stateFor(provider);
      if (result.status === "skipped") return;
      const at = timestamp();
      if (result.status === "error") {
        if (!dryRun) state.fingerprint = "";
        setStatus(state, { phase: "error", error: result.error, lastCheckedAt: at });
        return;
      }
      if (!dryRun) state.fingerprint = sourceFingerprint ?? "";
      setStatus(state, {
        phase: dryRun ? "preview" : "synced",
        error: undefined,
        summary: result.summary,
        counts: diffCounts(result),
        lastCheckedAt: at,
        ...(!dryRun ? { lastSyncedAt: at } : {}),
      });
    },

    async dispose() {
      disposed = true;
      for (const state of states.values()) {
        state.generation++;
        clearTimeout(state.timer);
        state.timer = undefined;
        state.cancelSleep?.();
        state.stop?.();
        state.stop = undefined;
      }
      await Promise.allSettled([...states.values()].map((state) => state.running));
    },
  };
}
