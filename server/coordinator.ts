import { homedir } from "node:os";
import { join } from "node:path";
import { diag, type Diagnostic } from "../shared/diagnostics";
import { parsePaseoModelList, type PaseoModel } from "../shared/model";
import type {
  CachedProviderResult,
  HostPlatform,
  PreviewOkResult,
  PreviewOutput,
  PreviewProviderResult,
  ProviderRuntimeStatus,
  StatusSnapshot,
  SyncOutput,
  SyncProviderResult,
} from "../shared/rpc";
import {
  providerPreferenceKey,
  providerPreferences,
  type ModelSyncPreferences,
  type SyncProvider,
} from "../shared/settings";
import { diffModels, sameModels } from "./diff";
import { diagnosticError, safeDiagnostic } from "./errors";
import { sourceStamp, unrefTimer, watchSourceFiles } from "./file-monitor";
import type { ModelSourceResult } from "./sources/io";
import {
  createSourceRegistry,
  type ProviderAvailabilityEntry,
  type ProviderBinding,
  type SourceRegistry,
} from "./sources/registry";
import type { LaunchEntry } from "./sources/types";

export const PLUGIN_VERSION = "0.4.0";

const DEFAULT_DEBOUNCE_MS = 1000;
const DEFAULT_STABILITY_CHECK_MS = 250;
const DEFAULT_RETRY_DELAYS_MS = [1000, 3000, 10_000] as const;
const DEFAULT_PROVIDER_REFRESH_MS = 30_000;
const DEFAULT_PROVIDER_REFRESH_RETRY_MS = [1000, 3000, 10_000] as const;

export interface DaemonProviderEntry extends LaunchEntry {
  models?: unknown;
  additionalModels?: unknown;
}

export interface DaemonConfigShape {
  providers?: Record<string, DaemonProviderEntry>;
}

export type ModelsConfigPatch = {
  providers: Record<SyncProvider, { models: PaseoModel[]; additionalModels: PaseoModel[] }>;
};

export interface CoordinatorPaseo {
  config: {
    get(): Promise<{ config: DaemonConfigShape }>;
    patch(patch: ModelsConfigPatch): Promise<{ config: DaemonConfigShape }>;
  };
  providers: {
    listAvailable(): Promise<{ providers: ProviderAvailabilityEntry[]; error?: string | null }>;
  };
}

export type CoordinatorSettingsState =
  | { status: "ready"; values: ModelSyncPreferences }
  | { status: "error" };

export interface CoordinatorTimings {
  debounceMs?: number;
  stabilityCheckMs?: number;
  retryDelaysMs?: readonly number[];
  providerRefreshMs?: number;
  providerRefreshRetryMs?: readonly number[];
}

export interface CoordinatorPorts {
  readSettings(): Promise<CoordinatorSettingsState>;
  subscribeSettings(listener: (state: CoordinatorSettingsState) => void): () => void;
  withBackgroundPaseo<T>(work: (paseo: CoordinatorPaseo) => Promise<T>): Promise<T>;
  registry?: SourceRegistry;
  watch?: typeof watchSourceFiles;
  stamp?: typeof sourceStamp;
  now?: () => Date;
  version?: string;
  home?: () => string;
  platform?: NodeJS.Platform;
  env?: Readonly<Record<string, string | undefined>>;
  timings?: CoordinatorTimings;
}

export interface SyncCoordinator {
  start(): void;
  status(paseo: CoordinatorPaseo): Promise<StatusSnapshot>;
  subscribe(
    paseo: CoordinatorPaseo,
    push: (snapshot: StatusSnapshot) => Promise<void>,
    signal: AbortSignal,
  ): void;
  preview(paseo: CoordinatorPaseo, input: { provider?: SyncProvider }): Promise<PreviewOutput>;
  sync(paseo: CoordinatorPaseo, input: { provider?: SyncProvider; dryRun?: boolean }): Promise<SyncOutput>;
  dispose(): Promise<void>;
}

type ValidSource = Extract<ModelSourceResult, { ok: true }>;

interface ProviderRuntimeState {
  status: ProviderRuntimeStatus;
  initialized: boolean;
  enabled: boolean;
  generation: number;
  watchKey: string;
  sourceKey: string;
  preferenceKey: string;
  defaultEnabled: boolean;
  watching: boolean;
  fingerprint: string;
  attempts: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  cancelSleep: (() => void) | undefined;
  stop: (() => void) | undefined;
  running: Promise<void> | undefined;
}

interface Subscriber {
  paseo: CoordinatorPaseo;
  push: (snapshot: StatusSnapshot) => Promise<void>;
  signal: AbortSignal;
  inFlight: boolean;
  dirty: boolean;
}

type PreparedProvider =
  | { status: "ok"; result: PreviewOkResult; models: PaseoModel[]; needsWrite: boolean }
  | Exclude<PreviewProviderResult, { status: "ok" }>;

export function paseoHome(): string {
  return process.env.PASEO_HOME || join(homedir(), ".paseo");
}

function hostPlatform(platform: NodeJS.Platform): HostPlatform {
  if (platform === "win32" || platform === "darwin" || platform === "linux") return platform;
  return "other";
}

function samePaths(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((path, idx) => path === b[idx]);
}

function readConfiguredModels(
  config: DaemonConfigShape,
  provider: SyncProvider,
  field: "models" | "additionalModels",
): PaseoModel[] | undefined {
  const providers = config.providers;
  if (!providers || !Object.hasOwn(providers, provider)) return undefined;
  const parsed = parsePaseoModelList(providers[provider]?.[field]);
  if (parsed.state === "unset") return undefined;
  if (parsed.state === "configured") return parsed.models;
  throw diagnosticError("invalid_paseo_catalog", { provider, field, detail: parsed.error });
}

function cloneRuntimeStatus(status: ProviderRuntimeStatus): ProviderRuntimeStatus {
  return {
    ...status,
    ...(status.counts ? { counts: { ...status.counts } } : {}),
    ...(status.diagnostic ? { diagnostic: { ...status.diagnostic } } : {}),
    sources: [...status.sources],
  };
}

/**
 * Deep Sync Coordinator module: owns serialized execution, incremental per-provider file watching,
 * background discovery, stale-write cancellation, cached diffs, catalogVersion tracking, and live
 * StatusSnapshot fan-out to subscribed clients.
 */
export function createSyncCoordinator(ports: CoordinatorPorts): SyncCoordinator {
  const registry = ports.registry ?? createSourceRegistry();
  const watchFiles = ports.watch ?? watchSourceFiles;
  const computeStamp = ports.stamp ?? sourceStamp;
  const now = ports.now ?? (() => new Date());
  const version = ports.version ?? PLUGIN_VERSION;
  const resolveHome = ports.home ?? homedir;
  const platform = ports.platform ?? process.platform;
  const env = ports.env ?? process.env;

  const debounceMs = ports.timings?.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const stabilityCheckMs = ports.timings?.stabilityCheckMs ?? DEFAULT_STABILITY_CHECK_MS;
  const retryDelaysMs = ports.timings?.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const providerRefreshMs = ports.timings?.providerRefreshMs ?? DEFAULT_PROVIDER_REFRESH_MS;
  const providerRefreshRetryMs = ports.timings?.providerRefreshRetryMs ?? DEFAULT_PROVIDER_REFRESH_RETRY_MS;

  const states = new Map<SyncProvider, ProviderRuntimeState>();
  const lastResults = new Map<SyncProvider, CachedProviderResult>();
  const subscribers = new Set<Subscriber>();

  let queueTail: Promise<void> = Promise.resolve();
  let disposed = false;
  let started = false;
  let unsubscribeSettings: (() => void) | undefined;
  let settingsGeneration = 0;
  let catalogVersion = 0;
  let activeBindings = new Map<SyncProvider, ProviderBinding>();
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshPending: Promise<void> = Promise.resolve();
  let discoveryFailures = 0;
  let discoveryError: Diagnostic | undefined;

  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = queueTail.then(work);
    queueTail = next.then(() => undefined, () => undefined);
    return next;
  }

  function timestamp(): string {
    return now().toISOString();
  }

  async function readPreferencesOrThrow(): Promise<ModelSyncPreferences> {
    try {
      const state = await ports.readSettings();
      if (state.status === "ready") return state.values;
    } catch {
      // Settings backend errors can include preference values.
    }
    throw diagnosticError("invalid_settings");
  }

  async function readPreferencesOrNull(): Promise<ModelSyncPreferences | null> {
    return readPreferencesOrThrow().catch(() => null);
  }

  async function readHostState(
    paseo: CoordinatorPaseo,
    preferences: ModelSyncPreferences | null,
  ): Promise<{ config: DaemonConfigShape; bindings: Map<SyncProvider, ProviderBinding> }> {
    let configResult: { config: DaemonConfigShape };
    let availability: { providers: ProviderAvailabilityEntry[]; error?: string | null };
    try {
      [configResult, availability] = await Promise.all([
        paseo.config.get(),
        paseo.providers.listAvailable(),
      ]);
    } catch {
      throw diagnosticError("paseo_config_read_failed");
    }
    if (availability.error) {
      throw diagnosticError("paseo_status_read_failed");
    }

    const bindings = registry.resolveProviders({
      configProviders: configResult.config.providers,
      availableProviders: availability.providers,
      preferences,
      home: resolveHome(),
      platform,
      env,
    });
    return { config: configResult.config, bindings };
  }

  async function sourceVersion(binding: ProviderBinding): Promise<string> {
    const paths = await binding.paths();
    return JSON.stringify([binding.sourceKey, paths, await computeStamp(paths)]);
  }

  async function fallbackSourcePath(binding: ProviderBinding, provider: SyncProvider): Promise<string> {
    try {
      const paths = await binding.paths();
      return paths[0] ?? provider;
    } catch {
      return provider;
    }
  }

  let lastAppliedPreferences: ModelSyncPreferences | null = null;

  function clearStaleResultsForPreferenceChange(
    prev: ModelSyncPreferences | null,
    next: ModelSyncPreferences | null,
  ) {
    if (!next) {
      lastResults.clear();
      return;
    }
    if (!prev) return;
    for (const provider of [...lastResults.keys()]) {
      const before = providerPreferences(prev, provider);
      const after = providerPreferences(next, provider);
      if (
        before?.enabled !== after?.enabled ||
        before?.sourceFormat !== after?.sourceFormat ||
        before?.sourcePath !== after?.sourcePath
      ) {
        lastResults.delete(provider);
      }
    }
  }

  function stateFor(provider: SyncProvider): ProviderRuntimeState {
    const existing = states.get(provider);
    if (existing) return existing;
    const created: ProviderRuntimeState = {
      status: { phase: "idle", sources: [] },
      initialized: false,
      enabled: false,
      generation: 0,
      watchKey: "",
      sourceKey: "",
      preferenceKey: "",
      defaultEnabled: false,
      watching: false,
      fingerprint: "",
      attempts: 0,
      timer: undefined,
      cancelSleep: undefined,
      stop: undefined,
      running: undefined,
    };
    states.set(provider, created);
    return created;
  }

  function setStatus(state: ProviderRuntimeState, patch: Partial<ProviderRuntimeStatus>) {
    state.status = { ...state.status, ...patch };
  }

  function notifySubscribers() {
    if (disposed || subscribers.size === 0) return;
    for (const sub of [...subscribers]) {
      if (sub.signal.aborted) {
        subscribers.delete(sub);
        continue;
      }
      void flushSubscriber(sub);
    }
  }

  async function flushSubscriber(sub: Subscriber) {
    if (sub.inFlight) {
      sub.dirty = true;
      return;
    }
    sub.inFlight = true;
    try {
      do {
        sub.dirty = false;
        if (disposed || sub.signal.aborted) break;
        const snapshot = await buildStatusSnapshot(sub.paseo, { allowFallback: true }).catch(() => null);
        if (!snapshot || disposed || sub.signal.aborted) break;
        await sub.push(snapshot).catch(() => undefined);
      } while (sub.dirty && !disposed && !sub.signal.aborted);
    } finally {
      sub.inFlight = false;
      if (sub.signal.aborted) subscribers.delete(sub);
    }
  }

  function waitForStability(state: ProviderRuntimeState): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const finish = (completed: boolean) => {
        clearTimeout(timer);
        if (state.cancelSleep === cancel) state.cancelSleep = undefined;
        resolve(completed);
      };
      const cancel = () => finish(false);
      const timer = setTimeout(() => finish(true), stabilityCheckMs);
      unrefTimer(timer);
      state.cancelSleep = cancel;
    });
  }

  function stopProviderWatch(state: ProviderRuntimeState) {
    state.generation += 1;
    state.watching = false;
    clearTimeout(state.timer);
    state.timer = undefined;
    state.cancelSleep?.();
    state.stop?.();
    state.stop = undefined;
  }

  function recordCachedResult(
    provider: SyncProvider,
    kind: "preview" | "sync",
    result: PreviewProviderResult | SyncProviderResult,
    at: string,
  ) {
    if (result.status === "skipped") return;
    lastResults.set(provider, { kind, at, result });
  }

  function recordOutcome(
    provider: SyncProvider,
    result: SyncProviderResult | PreviewProviderResult,
    options: { kind: "preview" | "sync"; written: boolean; sourceFingerprint?: string; at?: string },
  ) {
    const state = stateFor(provider);
    if (result.status === "skipped") return;
    const at = options.at ?? timestamp();
    recordCachedResult(provider, options.kind, result, at);

    if (result.status === "error") {
      if (options.kind === "sync") state.fingerprint = "";
      setStatus(state, {
        phase: "error",
        diagnostic: result.error,
        lastCheckedAt: at,
      });
      return;
    }

    if (options.written) {
      state.fingerprint = options.sourceFingerprint ?? "";
    }
    setStatus(state, {
      phase: options.kind === "preview" ? "preview" : "synced",
      diagnostic: undefined,
      counts: { ...result.counts },
      lastCheckedAt: at,
      ...(options.kind === "sync" ? { lastSyncedAt: at } : {}),
    });
  }

  async function prepareProvider(
    config: DaemonConfigShape,
    bindings: ReadonlyMap<SyncProvider, ProviderBinding>,
    provider: SyncProvider,
    preRead?: ValidSource,
  ): Promise<PreparedProvider> {
    const binding = bindings.get(provider);
    if (!binding) {
      return { status: "skipped", provider, reason: diag("provider_unavailable_for_sync") };
    }
    if (binding.status.disabledInPaseo) {
      return { status: "skipped", provider, reason: diag("provider_disabled_in_paseo") };
    }
    if (!binding.status.syncable) {
      return { status: "skipped", provider, reason: diag("provider_catalog_only") };
    }
    if (!binding.enabled) {
      return { status: "skipped", provider, reason: diag("provider_disabled_in_settings") };
    }

    let fallback = diag("file_read_failed", { path: await fallbackSourcePath(binding, provider) });
    try {
      const source = preRead ?? await binding.read();
      if (!source.ok) {
        return { status: "error", provider, error: source.error };
      }

      fallback = diag("paseo_read_failed", { provider });
      const current = readConfiguredModels(config, provider, "models");
      const additional = readConfiguredModels(config, provider, "additionalModels") ?? [];
      const diff = diffModels(current, source.models, additional);
      return {
        status: "ok",
        models: diff.next,
        needsWrite: !sameModels(current ?? [], diff.next) || additional.length > 0,
        result: {
          status: "ok",
          provider,
          sources: source.sources,
          models: diff.models,
          counts: diff.counts,
          ...(diff.reordered ? { reordered: true } : {}),
          ...(additional.length > 0 ? { clearsAdditionalModels: true } : {}),
        },
      };
    } catch (error) {
      return { status: "error", provider, error: safeDiagnostic(error, fallback) };
    }
  }

  async function applyPrepared(
    paseo: CoordinatorPaseo,
    provider: SyncProvider,
    prepared: Extract<PreparedProvider, { status: "ok" }>,
    dryRun: boolean,
    canWrite?: () => Promise<boolean>,
  ): Promise<SyncProviderResult> {
    if (dryRun || !prepared.needsWrite) {
      return { ...prepared.result, written: false };
    }

    let fallback = diag("paseo_write_failed", { provider });
    try {
      if (canWrite && !(await canWrite())) {
        return { status: "skipped", provider, reason: diag("source_changed_cancelled") };
      }
      // Clearing additionalModels ensures legacy overlay entries never mask the synced catalog.
      const patched = (await paseo.config.patch({
        providers: { [provider]: { models: prepared.models, additionalModels: [] } },
      })).config;
      fallback = diag("paseo_readback_mismatch", { provider });
      const readBack = readConfiguredModels(patched, provider, "models");
      const overlay = readConfiguredModels(patched, provider, "additionalModels");
      if (!sameModels(readBack, prepared.models) || (overlay !== undefined && overlay.length > 0)) {
        return { status: "error", provider, error: fallback };
      }
      catalogVersion += 1;
      return { ...prepared.result, written: true };
    } catch (error) {
      return { status: "error", provider, error: safeDiagnostic(error, fallback) };
    }
  }

  function scheduleWatchCheck(provider: SyncProvider, delay = debounceMs, resetRetry = true) {
    const state = states.get(provider);
    if (!state || disposed || !state.watching) return;
    state.generation += 1;
    if (resetRetry) state.attempts = 0;
    clearTimeout(state.timer);
    state.cancelSleep?.();
    state.timer = setTimeout(() => {
      state.timer = undefined;
      const previous = state.running ?? Promise.resolve();
      const generation = state.generation;
      const run = previous.then(() => runAutoCheck(provider, generation));
      state.running = run;
      void run.finally(() => {
        if (state.running === run) state.running = undefined;
      });
    }, delay);
    unrefTimer(state.timer);
  }

  function failAutoCheck(provider: SyncProvider, diagnostic: Diagnostic, checkedAt = timestamp()) {
    const state = stateFor(provider);
    state.fingerprint = "";
    setStatus(state, { phase: "error", diagnostic, lastCheckedAt: checkedAt });
    notifySubscribers();
    const delay = retryDelaysMs[state.attempts];
    state.attempts += 1;
    if (delay !== undefined) {
      scheduleWatchCheck(provider, delay, false);
    }
  }

  async function runAutoCheck(provider: SyncProvider, generation: number) {
    const state = states.get(provider);
    if (!state) return;
    const active = () => !disposed && state.watching && state.generation === generation;
    const expectedBinding = activeBindings.get(provider);
    if (!expectedBinding || !active()) return;

    setStatus(state, { phase: "checking", diagnostic: undefined });
    notifySubscribers();

    try {
      const preferences = await readPreferencesOrThrow();
      if (!active()) return;
      if (
        preferences.autoSyncMode === "off" ||
        providerPreferenceKey(preferences, provider, state.defaultEnabled) !== state.preferenceKey
      ) {
        return;
      }

      const paths = await expectedBinding.paths();
      if (!active()) return;
      if (!state.stop || !samePaths(paths, state.status.sources)) {
        state.stop?.();
        state.stop = paths.length > 0 ? watchFiles(paths, () => scheduleWatchCheck(provider)) : undefined;
        setStatus(state, { sources: paths });
      }

      const before = await computeStamp(paths);
      const stable = async () =>
        samePaths(paths, await expectedBinding.paths()) && before === (await computeStamp(paths));

      const source = await expectedBinding.read();
      const settled = await waitForStability(state);
      if (!settled || !active()) return;
      if (!(await stable())) {
        setStatus(state, { phase: "waiting" });
        notifySubscribers();
        scheduleWatchCheck(provider);
        return;
      }

      const checkedAt = timestamp();
      setStatus(state, { lastCheckedAt: checkedAt });
      if (!source.ok) {
        failAutoCheck(provider, source.error, checkedAt);
        return;
      }

      const dryRun = preferences.autoSyncMode !== "apply";
      if (!dryRun && source.models.length === 0) {
        setStatus(state, {
          phase: "paused",
          counts: undefined,
          diagnostic: diag("empty_source_paused"),
        });
        notifySubscribers();
        return;
      }

      const fingerprint = JSON.stringify(source.models);
      if (fingerprint === state.fingerprint) {
        setStatus(state, { phase: dryRun ? "preview" : "synced", diagnostic: undefined });
        notifySubscribers();
        return;
      }

      const currentStillValid = async () =>
        active() &&
        providerPreferenceKey(await readPreferencesOrThrow(), provider, state.defaultEnabled) === state.preferenceKey &&
        (await stable()) &&
        active();

      // Clear previous fingerprint before attempting execution so a failed/cancelled write never blocks recovery.
      state.fingerprint = "";
      const result = await enqueue(async (): Promise<SyncProviderResult> => {
        if (!(await currentStillValid())) {
          return { status: "skipped", provider, reason: diag("source_changed_cancelled") };
        }
        return ports.withBackgroundPaseo(async (paseo) => {
          const { config, bindings } = await readHostState(paseo, preferences);
          const actual = bindings.get(provider);
          if (!actual?.enabled || actual.sourceKey !== expectedBinding.sourceKey) {
            reconcileWatchers(preferences, bindings);
            return { status: "skipped", provider, reason: diag("source_changed_cancelled") };
          }
          const prepared = await prepareProvider(config, bindings, provider, source);
          if (prepared.status !== "ok") return prepared;
          return applyPrepared(paseo, provider, prepared, dryRun, async () => {
            if (!(await currentStillValid())) return false;
            const latest = (await readHostState(paseo, preferences)).bindings.get(provider);
            return Boolean(
              latest?.enabled &&
              latest.sourceKey === expectedBinding.sourceKey &&
              (await currentStillValid()),
            );
          });
        });
      });

      if (!active()) return;
      if (result.status === "error") {
        failAutoCheck(provider, result.error);
      } else if (result.status === "ok") {
        state.attempts = 0;
        state.fingerprint = fingerprint;
        const doneAt = timestamp();
        recordCachedResult(provider, dryRun ? "preview" : "sync", result, doneAt);
        setStatus(state, {
          phase: dryRun ? "preview" : "synced",
          counts: { ...result.counts },
          diagnostic: undefined,
          lastCheckedAt: doneAt,
          ...(!dryRun ? { lastSyncedAt: doneAt } : {}),
        });
        notifySubscribers();
      } else {
        setStatus(state, { phase: "waiting" });
        notifySubscribers();
        const delay = retryDelaysMs[state.attempts] ?? providerRefreshMs;
        state.attempts += 1;
        scheduleWatchCheck(provider, delay, false);
      }
    } catch (error) {
      if (active()) {
        failAutoCheck(provider, safeDiagnostic(error, diag("auto_sync_failed")));
      }
    }
  }

  /**
   * Incremental binding & watcher reconciliation: tracks sourceKey/enabled transitions to drop
   * stale cached diffs regardless of autoSyncMode, while keeping watchers and fingerprints
   * untouched for providers whose effective preference key + source key did not change.
   */
  function reconcileWatchers(
    preferences: ModelSyncPreferences | null,
    bindings: ReadonlyMap<SyncProvider, ProviderBinding>,
    options?: { notify?: boolean },
  ) {
    if (disposed) return;
    activeBindings = new Map(bindings);
    let changed = false;

    const autoEnabled = Boolean(preferences && preferences.autoSyncMode !== "off");
    const allProviders = new Set<SyncProvider>([...states.keys(), ...bindings.keys()]);

    for (const provider of allProviders) {
      const binding = bindings.get(provider);
      const state = stateFor(provider);

      // Drop stale cached diff if the provider disappeared, was disabled, or changed source binding.
      const nextSourceKey = binding?.sourceKey ?? "";
      const nextEnabled = Boolean(binding?.enabled);
      const sourceChanged = state.initialized && state.sourceKey !== nextSourceKey;
      const becameDisabled = state.initialized && state.enabled && !nextEnabled;

      if (sourceChanged || becameDisabled || !binding) {
        if (lastResults.delete(provider)) {
          changed = true;
        }
        state.fingerprint = "";
        if (sourceChanged || becameDisabled) {
          setStatus(state, { phase: "idle", counts: undefined, diagnostic: undefined });
          changed = true;
        }
      }
      state.initialized = true;
      state.sourceKey = nextSourceKey;
      state.enabled = nextEnabled;

      if (!binding) {
        if (state.watching || state.watchKey !== "") {
          stopProviderWatch(state);
          state.watchKey = "";
          state.preferenceKey = "";
          state.fingerprint = "";
          setStatus(state, { phase: "idle", sources: [], diagnostic: undefined, counts: undefined });
          changed = true;
        }
        continue;
      }

      const defaultEnabled = binding.status.defaultEnabled;
      const prefKey = preferences ? providerPreferenceKey(preferences, provider, defaultEnabled) : "";
      const shouldWatch = autoEnabled && binding.enabled;
      const watchKey = shouldWatch ? JSON.stringify([prefKey, binding.sourceKey]) : "";

      if (state.watchKey === watchKey) {
        continue;
      }

      changed = true;
      stopProviderWatch(state);
      state.watchKey = watchKey;
      state.preferenceKey = prefKey;
      state.defaultEnabled = defaultEnabled;
      state.fingerprint = "";
      state.watching = shouldWatch;

      if (shouldWatch) {
        setStatus(state, {
          phase: "waiting",
          sources: [],
          diagnostic: undefined,
        });
        scheduleWatchCheck(provider);
      } else if (state.status.phase === "waiting" || state.status.phase === "checking" || state.status.phase === "paused") {
        setStatus(state, {
          phase: "idle",
          sources: [],
          diagnostic: undefined,
        });
      }
    }

    if (changed && options?.notify !== false) notifySubscribers();
  }

  function stopAllWatchers() {
    let changed = false;
    for (const state of states.values()) {
      if (state.watching || state.watchKey !== "") {
        stopProviderWatch(state);
        state.watchKey = "";
        state.preferenceKey = "";
        state.fingerprint = "";
        if (state.status.phase === "waiting" || state.status.phase === "checking" || state.status.phase === "paused") {
          setStatus(state, { phase: "idle", sources: [], diagnostic: undefined });
        }
        changed = true;
      }
    }
    if (changed) notifySubscribers();
  }

  function queueDiscoveryRefresh(preferences: ModelSyncPreferences, generation: number) {
    refreshPending = refreshPending.then(async () => {
      const current = () => !disposed && generation === settingsGeneration;
      if (!current()) return;
      try {
        const { bindings } = await ports.withBackgroundPaseo((paseo) => readHostState(paseo, preferences));
        if (!current()) return;
        const hadError = discoveryError !== undefined;
        discoveryFailures = 0;
        discoveryError = undefined;
        reconcileWatchers(preferences, bindings);
        if (hadError) notifySubscribers();
      } catch (error) {
        if (current()) {
          discoveryFailures += 1;
          discoveryError = safeDiagnostic(error, diag("auto_discovery_failed"));
          notifySubscribers();
        }
      } finally {
        if (current()) {
          const delay = providerRefreshRetryMs[discoveryFailures - 1] ?? providerRefreshMs;
          refreshTimer = setTimeout(() => queueDiscoveryRefresh(preferences, generation), delay);
          unrefTimer(refreshTimer);
        }
      }
    });
  }

  function applySettings(preferences: ModelSyncPreferences | null) {
    if (disposed) return;
    clearStaleResultsForPreferenceChange(lastAppliedPreferences, preferences);
    lastAppliedPreferences = preferences;
    settingsGeneration += 1;
    clearTimeout(refreshTimer);
    refreshTimer = undefined;
    discoveryFailures = 0;
    discoveryError = undefined;

    if (!preferences || preferences.autoSyncMode === "off") {
      stopAllWatchers();
      notifySubscribers();
      return;
    }

    // Keep existing watchers alive while discovering updated provider bindings; reconcile incrementally.
    queueDiscoveryRefresh(preferences, settingsGeneration);
    notifySubscribers();
  }

  async function buildStatusSnapshot(
    paseo: CoordinatorPaseo,
    options?: { allowFallback?: boolean },
  ): Promise<StatusSnapshot> {
    const preferences = await readPreferencesOrNull();
    let bindings: ReadonlyMap<SyncProvider, ProviderBinding>;
    try {
      const host = await readHostState(paseo, preferences);
      bindings = host.bindings;
      // Opportunistically clear stale background discovery errors when live RPC succeeds.
      if (discoveryError !== undefined) {
        discoveryFailures = 0;
        discoveryError = undefined;
      }
      reconcileWatchers(preferences, bindings, { notify: false });
    } catch (error) {
      if (!options?.allowFallback || activeBindings.size === 0) throw error;
      bindings = activeBindings;
      discoveryError ??= safeDiagnostic(error, diag("auto_discovery_failed"));
    }

    const providers = await Promise.all([...bindings.values()].map(async (binding) => {
      const runtime = cloneRuntimeStatus(states.get(binding.status.provider)?.status ?? { phase: "idle", sources: [] });
      runtime.sources = await binding.paths();
      return {
        ...binding.status,
        runtime,
      };
    }));

    const serializedResults: Record<SyncProvider, CachedProviderResult> = {};
    for (const [provider, cached] of lastResults) {
      if (bindings.has(provider)) {
        serializedResults[provider] = cached;
      }
    }

    return {
      version,
      platform: hostPlatform(platform),
      autoSyncMode: preferences?.autoSyncMode ?? "off",
      catalogVersion,
      ...(!preferences ? { settingsError: diag("invalid_settings") } : {}),
      ...(discoveryError ? { discoveryError } : {}),
      formats: registry.formats(),
      providers,
      ...(Object.keys(serializedResults).length > 0 ? { lastResults: serializedResults } : {}),
    };
  }

  function targetProviders(
    bindings: ReadonlyMap<SyncProvider, ProviderBinding>,
    requested?: SyncProvider,
  ): SyncProvider[] {
    if (requested) return [requested];
    return [...bindings.values()]
      .filter((binding) => binding.status.syncable && !binding.status.disabledInPaseo)
      .map((binding) => binding.status.provider);
  }

  return {
    start() {
      if (started || disposed) return;
      started = true;
      unsubscribeSettings = ports.subscribeSettings((state) => {
        applySettings(state.status === "ready" ? state.values : null);
      });
      const initialGeneration = settingsGeneration;
      void readPreferencesOrNull().then((preferences) => {
        if (!disposed && settingsGeneration === initialGeneration) {
          applySettings(preferences);
        }
      });
    },

    status(paseo) {
      return buildStatusSnapshot(paseo);
    },

    subscribe(paseo, push, signal) {
      if (disposed || signal.aborted) return;
      const sub: Subscriber = { paseo, push, signal, inFlight: false, dirty: false };
      subscribers.add(sub);
      signal.addEventListener("abort", () => {
        subscribers.delete(sub);
      }, { once: true });
      void flushSubscriber(sub);
    },

    preview(paseo, input) {
      return enqueue(async () => {
        const preferences = await readPreferencesOrThrow();
        const { config, bindings } = await readHostState(paseo, preferences);
        lastAppliedPreferences ??= preferences;
        reconcileWatchers(preferences, bindings, { notify: false });
        const results: PreviewProviderResult[] = [];
        for (const provider of targetProviders(bindings, input.provider)) {
          const prepared = await prepareProvider(config, bindings, provider);
          const item: PreviewProviderResult = prepared.status === "ok" ? prepared.result : prepared;
          results.push(item);
          recordOutcome(provider, item, { kind: "preview", written: false });
        }
        notifySubscribers();
        return { results };
      });
    },

    sync(paseo, input) {
      const dryRun = input.dryRun === true;
      return enqueue(async () => {
        const preferences = await readPreferencesOrThrow();
        const { config, bindings } = await readHostState(paseo, preferences);
        lastAppliedPreferences ??= preferences;
        reconcileWatchers(preferences, bindings, { notify: false });
        let latestConfig = config;
        const results: SyncProviderResult[] = [];

        for (const provider of targetProviders(bindings, input.provider)) {
          const binding = bindings.get(provider);
          let beforeVersion: string | undefined;
          let preRead: ValidSource | undefined;
          let fingerprint: string | undefined;

          if (binding && binding.enabled && !binding.status.disabledInPaseo && binding.status.syncable) {
            const fallbackPath = await fallbackSourcePath(binding, provider);
            try {
              if (!dryRun) {
                beforeVersion = await sourceVersion(binding);
              }
              const source = await binding.read();
              if (!source.ok) {
                const errItem: SyncProviderResult = { status: "error", provider, error: source.error };
                results.push(errItem);
                recordOutcome(provider, errItem, { kind: dryRun ? "preview" : "sync", written: false });
                continue;
              }
              preRead = source;
              fingerprint = JSON.stringify(source.models);
            } catch (error) {
              const errItem: SyncProviderResult = {
                status: "error",
                provider,
                error: safeDiagnostic(error, diag("file_read_failed", { path: fallbackPath })),
              };
              results.push(errItem);
              recordOutcome(provider, errItem, { kind: dryRun ? "preview" : "sync", written: false });
              continue;
            }
          }

          const prepared = await prepareProvider(latestConfig, bindings, provider, preRead);
          if (prepared.status !== "ok") {
            results.push(prepared);
            recordOutcome(provider, prepared, { kind: dryRun ? "preview" : "sync", written: false });
            continue;
          }

          const defaultEnabled = binding!.status.defaultEnabled;
          const prefKey = providerPreferenceKey(preferences, provider, defaultEnabled);

          const applied = await applyPrepared(paseo, provider, prepared, dryRun, async () => {
            if (disposed) return false;
            const latestPrefs = await readPreferencesOrThrow();
            if (providerPreferenceKey(latestPrefs, provider, defaultEnabled) !== prefKey) return false;
            const latestHost = await readHostState(paseo, latestPrefs);
            const actual = latestHost.bindings.get(provider);
            if (!actual?.enabled) return false;
            const currentVersion = await sourceVersion(actual);
            if (beforeVersion !== currentVersion) return false;
            const recheckPrefs = await readPreferencesOrThrow();
            return !disposed && providerPreferenceKey(recheckPrefs, provider, defaultEnabled) === prefKey;
          });

          if (applied.status === "ok" && applied.written) {
            // Refresh config snapshot in memory for subsequent providers in the same batch.
            latestConfig = (await paseo.config.get().catch(() => ({ config: latestConfig }))).config;
          }

          results.push(applied);
          recordOutcome(provider, applied, {
            kind: dryRun ? "preview" : "sync",
            written: applied.status === "ok" && applied.written,
            sourceFingerprint: fingerprint,
          });
        }

        notifySubscribers();
        return { dryRun, results };
      });
    },

    async dispose() {
      disposed = true;
      clearTimeout(refreshTimer);
      refreshTimer = undefined;
      unsubscribeSettings?.();
      unsubscribeSettings = undefined;
      subscribers.clear();

      for (const state of states.values()) {
        stopProviderWatch(state);
      }
      await Promise.allSettled([
        refreshPending,
        queueTail,
        ...[...states.values()].map((state) => state.running),
      ]);
    },
  };
}
