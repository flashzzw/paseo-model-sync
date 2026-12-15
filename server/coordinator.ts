import { homedir } from "node:os";
import { join } from "node:path";
import { extractTransformOptions, transformCatalogModels } from "../shared/catalog-transform";
import { diag, type Diagnostic } from "../shared/diagnostics";
import {
  findSnapshotEntry,
  mergeCatalogModels,
  normalizeSnapshotModels,
  normalizeSnapshotModes,
  parsePaseoModelList,
  toPaseoCatalog,
  type PaseoModel,
  type ProviderSnapshotLike,
} from "../shared/model";
import type {
  ApplyCatalogEditsOutput,
  CachedProviderResult,
  ClearOverrideOutput,
  HostPlatform,
  PreviewOkResult,
  PreviewOutput,
  PreviewProviderResult,
  ProviderRuntimeStatus,
  RefreshOkResult,
  RefreshOutput,
  RefreshProviderResult,
  RefreshTrigger,
  StatusSnapshot,
  SyncOutput,
  SyncProviderResult,
} from "../shared/rpc";
import {
  DEFAULT_REFRESH_INTERVAL_SEC,
  providerPreferenceKey,
  providerPreferences,
  type CatalogStrategy,
  type ModelSyncPreferences,
  type SyncProvider,
} from "../shared/settings";
import { diffModels, sameModels } from "./diff";
import type { CodexDirectRefreshResult } from "./codex-direct";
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

export const PLUGIN_VERSION = "0.7.0";

const DEFAULT_DEBOUNCE_MS = 1000;
const DEFAULT_STABILITY_CHECK_MS = 250;
const DEFAULT_RETRY_DELAYS_MS = [1000, 3000, 10_000] as const;
const DEFAULT_PROVIDER_REFRESH_MS = 30_000;
const DEFAULT_PROVIDER_REFRESH_RETRY_MS = [1000, 3000, 10_000] as const;
const DEFAULT_REFRESH_INTERVAL_UNIT_MS = 1000;
const DEFAULT_REFRESH_STAGGER_MS = 5000;
const DEFAULT_REFRESH_MAX_BACKOFF_MS = 1_800_000;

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
    snapshot?(): Promise<ProviderSnapshotLike>;
    refresh?(options?: { providers?: string[] }): Promise<{ acknowledged: boolean }>;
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
  /** Scale factor converting `refreshIntervalSec` to milliseconds (1000 in production; tests can set smaller values). */
  refreshIntervalUnitMs?: number;
  /** Stagger offset between periodic discovery providers to avoid concurrent ACP startups. */
  refreshStaggerMs?: number;
  /** Backoff ceiling in milliseconds after repeated periodic refresh failures. */
  refreshMaxBackoffMs?: number;
}

export interface CoordinatorPorts {
  readSettings(): Promise<CoordinatorSettingsState>;
  subscribeSettings(listener: (state: CoordinatorSettingsState) => void): () => void;
  withBackgroundPaseo<T>(work: (paseo: CoordinatorPaseo) => Promise<T>): Promise<T>;
  applyCodexDirectCatalog?(): Promise<boolean>;
  refreshCodexDirectCatalog?(): Promise<CodexDirectRefreshResult>;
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
  refresh(paseo: CoordinatorPaseo, input: { provider?: SyncProvider }): Promise<RefreshOutput>;
  clearOverride(
    paseo: CoordinatorPaseo,
    input: { provider: SyncProvider; refresh?: boolean },
  ): Promise<ClearOverrideOutput>;
  applyCatalogEdits(
    paseo: CoordinatorPaseo,
    input: {
      provider: SyncProvider;
      removeModelIds?: readonly string[];
      restoreModels?: readonly PaseoModel[];
    },
  ): Promise<ApplyCatalogEditsOutput>;
  dispose(): Promise<void>;
}

type ValidSource = Extract<ModelSourceResult, { ok: true }>;

interface ProviderRuntimeState {
  status: ProviderRuntimeStatus;
  initialized: boolean;
  enabled: boolean;
  strategy: CatalogStrategy | "";
  generation: number;
  watchKey: string;
  sourceKey: string;
  preferenceKey: string;
  defaultEnabled: boolean;
  watching: boolean;
  fingerprint: string;
  attempts: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  periodicTimer: ReturnType<typeof setTimeout> | undefined;
  periodicBaseMs: number;
  watchStamp: string;
  watchBaselineReady: boolean;
  refreshAttempts: number;
  cancelSleep: (() => void) | undefined;
  stop: (() => void) | undefined;
  running: Promise<void> | undefined;
  refreshInFlight: Promise<void> | undefined;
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
 * Deep Sync Coordinator module: owns dual-track orchestration (`file-sync` and
 * `discovery-refresh`), serialized config mutations, serialized background discovery refreshes,
 * incremental per-provider file watching and periodic scheduling, static override conflict
 * clearing, cached diffs, catalogVersion tracking, and live StatusSnapshot fan-out.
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
  const refreshIntervalUnitMs = ports.timings?.refreshIntervalUnitMs ?? DEFAULT_REFRESH_INTERVAL_UNIT_MS;
  const refreshStaggerMs = ports.timings?.refreshStaggerMs ?? DEFAULT_REFRESH_STAGGER_MS;
  const refreshMaxBackoffMs = ports.timings?.refreshMaxBackoffMs ?? DEFAULT_REFRESH_MAX_BACKOFF_MS;

  const states = new Map<SyncProvider, ProviderRuntimeState>();
  const lastResults = new Map<SyncProvider, CachedProviderResult>();
  const subscribers = new Set<Subscriber>();

  let queueTail: Promise<void> = Promise.resolve();
  let refreshQueueTail: Promise<void> = Promise.resolve();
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

  function enqueueBackgroundRefresh<T>(work: () => Promise<T>): Promise<T> {
    const next = refreshQueueTail.then(work);
    refreshQueueTail = next.then(() => undefined, () => undefined);
    return next;
  }

  function runPerProviderRefresh<T>(provider: SyncProvider, work: () => Promise<T>): Promise<T> {
    const state = stateFor(provider);
    const previous = state.refreshInFlight ?? Promise.resolve();
    const next = previous.then(work);
    const settled = next.then(() => undefined, () => undefined);
    state.refreshInFlight = settled;
    void settled.finally(() => {
      if (state.refreshInFlight === settled) state.refreshInFlight = undefined;
    });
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
  ): Promise<{
    config: DaemonConfigShape;
    bindings: Map<SyncProvider, ProviderBinding>;
    snapshot: ProviderSnapshotLike | undefined;
  }> {
    let configResult: { config: DaemonConfigShape };
    let availability: { providers: ProviderAvailabilityEntry[]; error?: string | null };
    let snapshot: ProviderSnapshotLike | undefined;
    try {
      [configResult, availability, snapshot] = await Promise.all([
        paseo.config.get(),
        paseo.providers.listAvailable(),
        paseo.providers.snapshot ? paseo.providers.snapshot().catch(() => undefined) : Promise.resolve(undefined),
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
    return { config: configResult.config, bindings, snapshot };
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
        before?.strategy !== after?.strategy ||
        before?.sourceFormat !== after?.sourceFormat ||
        before?.sourcePath !== after?.sourcePath ||
        JSON.stringify(before?.watchPaths ?? null) !== JSON.stringify(after?.watchPaths ?? null) ||
        before?.modelSortMode !== after?.modelSortMode ||
        JSON.stringify(before?.modelOrder ?? null) !== JSON.stringify(after?.modelOrder ?? null) ||
        JSON.stringify(before?.modelThinkingDefaults ?? null) !==
          JSON.stringify(after?.modelThinkingDefaults ?? null)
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
      strategy: "",
      generation: 0,
      watchKey: "",
      sourceKey: "",
      preferenceKey: "",
      defaultEnabled: false,
      watching: false,
      fingerprint: "",
      attempts: 0,
      timer: undefined,
      periodicTimer: undefined,
      periodicBaseMs: 0,
      watchStamp: "",
      watchBaselineReady: false,
      refreshAttempts: 0,
      cancelSleep: undefined,
      stop: undefined,
      running: undefined,
      refreshInFlight: undefined,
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
    clearTimeout(state.periodicTimer);
    state.periodicTimer = undefined;
    state.periodicBaseMs = 0;
    state.watchStamp = "";
    state.watchBaselineReady = false;
    state.cancelSleep?.();
    state.stop?.();
    state.stop = undefined;
    if (state.status.nextRefreshAt !== undefined) {
      setStatus(state, { nextRefreshAt: undefined });
    }
  }

  function recordCachedResult(provider: SyncProvider, entry: CachedProviderResult) {
    if (entry.result.status === "skipped") return;
    lastResults.set(provider, entry);
  }

  function recordOutcome(
    provider: SyncProvider,
    result: SyncProviderResult | PreviewProviderResult,
    options: { kind: "preview" | "sync"; written: boolean; sourceFingerprint?: string; at?: string },
  ) {
    const state = stateFor(provider);
    if (result.status === "skipped") return;
    const at = options.at ?? timestamp();
    if (options.kind === "preview") {
      recordCachedResult(provider, { kind: "preview", at, result: result as PreviewProviderResult });
    } else {
      recordCachedResult(provider, { kind: "sync", at, result: result as SyncProviderResult });
    }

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
    preferences: ModelSyncPreferences | null,
    preRead?: ValidSource,
  ): Promise<PreparedProvider> {
    const binding = bindings.get(provider);
    if (!binding) {
      return { status: "skipped", provider, reason: diag("provider_unavailable_for_sync") };
    }
    if (binding.status.disabledInPaseo) {
      return { status: "skipped", provider, reason: diag("provider_disabled_in_paseo") };
    }
    if (binding.status.strategy === "inspect-only") {
      return { status: "skipped", provider, reason: diag("provider_inspect_only") };
    }
    if (binding.status.strategy !== "file-sync") {
      return { status: "skipped", provider, reason: diag("provider_not_file_sync") };
    }
    if (!binding.status.syncable) {
      return { status: "skipped", provider, reason: diag("source_unbound") };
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

      const pref = preferences ? providerPreferences(preferences, provider) : undefined;
      const transformed = transformCatalogModels(source.models, extractTransformOptions(pref));

      fallback = diag("paseo_read_failed", { provider });
      const current = readConfiguredModels(config, provider, "models");
      const additional = readConfiguredModels(config, provider, "additionalModels") ?? [];
      const diff = diffModels(current, toPaseoCatalog(transformed.models), additional);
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
          ...(transformed.dedupedCount > 0 ? { dedupedCount: transformed.dedupedCount } : {}),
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

  async function executeProviderRefresh(
    paseo: CoordinatorPaseo,
    provider: SyncProvider,
    triggeredBy: RefreshTrigger,
    options?: { skipIfMasked?: boolean },
  ): Promise<RefreshProviderResult> {
    return runPerProviderRefresh(provider, async (): Promise<RefreshProviderResult> => {
      const preferences = await readPreferencesOrThrow();
      const { config, bindings, snapshot: beforeSnapshot } = await readHostState(paseo, preferences);
      lastAppliedPreferences ??= preferences;
      reconcileWatchers(preferences, bindings, { notify: false });

      const binding = bindings.get(provider);
      if (!binding) {
        return { status: "skipped", provider, reason: diag("provider_unavailable_for_sync") };
      }
      // Direct keeps its own probe scheduler and publishes a static catalog. Explicit refresh
      // must work while that publisher has disabled the provider after an upstream failure.
      if (binding.status.managedByCodexDirect && triggeredBy === "manual") {
        const state = stateFor(provider);
        setStatus(state, { phase: "refreshing", diagnostic: undefined });
        notifySubscribers();
        try {
          if (!ports.refreshCodexDirectCatalog) throw new Error("Codex Direct refresh is unavailable");
          const before = readConfiguredModels(config, provider, "models") ?? [];
          const refreshed = await ports.refreshCodexDirectCatalog();
          if (!refreshed.available) throw new Error("Codex Direct upstream is unavailable");
          const latest = (await paseo.config.get()).config;
          const after = readConfiguredModels(latest, provider, "models") ?? [];
          const diff = diffModels(before, after);
          if (!sameModels(before, after)) catalogVersion += 1;
          const at = timestamp();
          const result: RefreshOkResult = {
            status: "ok", provider, models: diff.models, counts: diff.counts,
            ...(diff.reordered ? { reordered: true } : {}), triggeredBy,
          };
          recordCachedResult(provider, { kind: "refresh", at, result });
          setStatus(state, {
            phase: "refreshed", diagnostic: undefined, counts: diff.counts,
            lastCheckedAt: at, lastRefreshedAt: at,
          });
          notifySubscribers();
          return result;
        } catch {
          const at = timestamp();
          const result: RefreshProviderResult = {
            status: "error", provider, error: diag("codex_direct_refresh_failed"),
          };
          recordCachedResult(provider, { kind: "refresh", at, result });
          setStatus(state, { phase: "error", diagnostic: result.error, lastCheckedAt: at });
          notifySubscribers();
          return result;
        }
      }
      if (binding.status.disabledInPaseo) {
        return { status: "skipped", provider, reason: diag("provider_disabled_in_paseo") };
      }
      if (binding.status.strategy === "inspect-only") {
        return { status: "skipped", provider, reason: diag("provider_inspect_only") };
      }
      if (binding.status.strategy !== "discovery-refresh") {
        return { status: "skipped", provider, reason: diag("provider_not_discovery_refresh") };
      }
      if (!binding.enabled) {
        return { status: "skipped", provider, reason: diag("provider_disabled_in_settings") };
      }
      if (options?.skipIfMasked && binding.status.staticOverrideMasking) {
        return {
          status: "skipped",
          provider,
          reason: diag("static_override_masking", {
            provider,
            count: binding.status.staticOverrideModelsCount,
          }),
        };
      }

      const state = stateFor(provider);
      if (!paseo.providers.refresh || !paseo.providers.snapshot) {
        const at = timestamp();
        const errItem: RefreshProviderResult = {
          status: "error",
          provider,
          error: diag("paseo_refresh_failed", { provider }),
        };
        recordCachedResult(provider, { kind: "refresh", at, result: errItem });
        setStatus(state, { phase: "error", diagnostic: errItem.error, lastCheckedAt: at });
        notifySubscribers();
        return errItem;
      }

      const beforeModels = normalizeSnapshotModels(beforeSnapshot, provider);
      const beforeFetchedAt = findSnapshotEntry(beforeSnapshot, provider)?.fetchedAt ?? undefined;

      setStatus(state, { phase: "refreshing", diagnostic: undefined });
      notifySubscribers();

      try {
        await paseo.providers.refresh({ providers: [provider] });
        const afterSnapshot = await paseo.providers.snapshot();
        const afterEntry = findSnapshotEntry(afterSnapshot, provider);
        const afterFetchedAt = afterEntry?.fetchedAt ?? undefined;
        const at = timestamp();

        const hasEntryError =
          afterEntry?.status === "error" ||
          (typeof afterEntry?.error === "string" && afterEntry.error.trim().length > 0);
        if (hasEntryError) {
          const errItem: RefreshProviderResult = {
            status: "error",
            provider,
            error: diag("paseo_refresh_error", { provider }),
          };
          recordCachedResult(provider, { kind: "refresh", at, result: errItem });
          setStatus(state, {
            phase: "error",
            diagnostic: errItem.error,
            lastCheckedAt: at,
            ...(afterFetchedAt ? { paseoFetchedAt: afterFetchedAt } : {}),
          });
          notifySubscribers();
          return errItem;
        }

        const afterModels = normalizeSnapshotModels(afterSnapshot, provider);
        const diff = diffModels(beforeModels, afterModels, []);
        if (!sameModels(beforeModels, afterModels) || afterFetchedAt !== beforeFetchedAt) {
          catalogVersion += 1;
        }

        const masked = binding.status.staticOverrideMasking;
        const ok: RefreshOkResult = {
          status: "ok",
          provider,
          models: diff.models,
          counts: diff.counts,
          ...(diff.reordered ? { reordered: true } : {}),
          ...(afterFetchedAt ? { fetchedAt: afterFetchedAt } : {}),
          ...(masked ? { maskedByStaticOverride: true } : {}),
          triggeredBy,
        };

        recordCachedResult(provider, { kind: "refresh", at, result: ok });
        setStatus(state, {
          phase: masked ? "paused" : "refreshed",
          diagnostic: masked
            ? diag("static_override_masking", {
                provider,
                count: binding.status.staticOverrideModelsCount,
              })
            : undefined,
          counts: { ...diff.counts },
          lastCheckedAt: at,
          lastRefreshedAt: at,
          ...(afterFetchedAt ? { paseoFetchedAt: afterFetchedAt } : {}),
        });
        notifySubscribers();
        return ok;
      } catch (error) {
        const at = timestamp();
        const errItem: RefreshProviderResult = {
          status: "error",
          provider,
          error: safeDiagnostic(error, diag("paseo_refresh_failed", { provider })),
        };
        recordCachedResult(provider, { kind: "refresh", at, result: errItem });
        setStatus(state, {
          phase: "error",
          diagnostic: errItem.error,
          lastCheckedAt: at,
        });
        notifySubscribers();
        return errItem;
      }
    });
  }

  function scheduleWatchCheck(provider: SyncProvider, delay = debounceMs, resetRetry = true) {
    const state = states.get(provider);
    if (!state || disposed || !state.watching || state.strategy !== "file-sync") return;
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
    if (!expectedBinding || expectedBinding.status.strategy !== "file-sync" || !active()) return;

    setStatus(state, { phase: "checking", diagnostic: undefined });
    notifySubscribers();

    try {
      const preferences = await readPreferencesOrThrow();
      if (!active()) return;
      if (
        preferences.autoSyncMode === "off" ||
        providerPreferenceKey(preferences, provider, state.defaultEnabled, "file-sync") !== state.preferenceKey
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
      const transformed = transformCatalogModels(
        source.models,
        extractTransformOptions(providerPreferences(preferences, provider)),
      );
      if (!dryRun && transformed.models.length === 0) {
        setStatus(state, {
          phase: "paused",
          counts: undefined,
          diagnostic: diag("empty_source_paused"),
        });
        notifySubscribers();
        return;
      }

      const fingerprint = JSON.stringify(transformed.models);
      if (fingerprint === state.fingerprint) {
        setStatus(state, { phase: dryRun ? "preview" : "synced", diagnostic: undefined });
        notifySubscribers();
        return;
      }

      const currentStillValid = async () =>
        active() &&
        providerPreferenceKey(await readPreferencesOrThrow(), provider, state.defaultEnabled, "file-sync") ===
          state.preferenceKey &&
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
          const prepared = await prepareProvider(config, bindings, provider, preferences, source);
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
        if (dryRun) {
          recordCachedResult(provider, { kind: "preview", at: doneAt, result });
        } else {
          recordCachedResult(provider, { kind: "sync", at: doneAt, result });
        }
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

  function schedulePeriodicDiscovery(provider: SyncProvider, generation: number, delayMs: number) {
    const state = states.get(provider);
    if (
      !state ||
      disposed ||
      !state.watching ||
      state.strategy !== "discovery-refresh" ||
      state.generation !== generation ||
      state.periodicBaseMs <= 0
    ) {
      return;
    }
    clearTimeout(state.periodicTimer);
    setStatus(state, { nextRefreshAt: new Date(now().getTime() + delayMs).toISOString() });
    state.periodicTimer = setTimeout(() => {
      state.periodicTimer = undefined;
      if (disposed || !state.watching || state.generation !== generation) return;
      setStatus(state, { nextRefreshAt: undefined });
      const run = enqueueBackgroundRefresh(() =>
        runBackgroundDiscoveryRefresh(provider, generation, "schedule"),
      );
      state.running = run;
      void run.finally(() => {
        if (state.running === run) state.running = undefined;
      });
    }, delayMs);
    unrefTimer(state.periodicTimer);
  }

  function computeRefreshBackoffMs(baseMs: number, attempts: number): number {
    const factor = 2 ** Math.min(Math.max(attempts, 1), 6);
    const ceiling = Math.max(baseMs, refreshMaxBackoffMs);
    return Math.min(baseMs * factor, ceiling);
  }

  async function runBackgroundDiscoveryRefresh(
    provider: SyncProvider,
    generation: number,
    triggeredBy: "watch" | "schedule",
  ) {
    const state = states.get(provider);
    if (!state) return;
    const active = () =>
      !disposed &&
      state.watching &&
      state.strategy === "discovery-refresh" &&
      state.generation === generation;
    if (!active()) return;

    try {
      const preferences = await readPreferencesOrThrow();
      if (!active()) return;
      if (
        !preferences.autoRefreshEnabled ||
        providerPreferenceKey(preferences, provider, state.defaultEnabled, "discovery-refresh") !==
          state.preferenceKey
      ) {
        return;
      }

      const result = await ports.withBackgroundPaseo((paseo) =>
        executeProviderRefresh(paseo, provider, triggeredBy, { skipIfMasked: true }),
      );
      if (!active()) return;

      if (result.status === "ok") {
        state.refreshAttempts = 0;
        if (state.periodicBaseMs > 0) {
          schedulePeriodicDiscovery(provider, generation, state.periodicBaseMs);
          notifySubscribers();
        }
      } else if (result.status === "error") {
        state.refreshAttempts += 1;
        if (state.periodicBaseMs > 0) {
          const backoff = computeRefreshBackoffMs(state.periodicBaseMs, state.refreshAttempts);
          schedulePeriodicDiscovery(provider, generation, backoff);
          notifySubscribers();
        }
      } else if (state.periodicBaseMs > 0) {
        schedulePeriodicDiscovery(provider, generation, state.periodicBaseMs);
        notifySubscribers();
      }
    } catch (error) {
      if (!active()) return;
      state.refreshAttempts += 1;
      setStatus(state, {
        phase: "error",
        diagnostic: safeDiagnostic(error, diag("auto_refresh_failed", { provider })),
        lastCheckedAt: timestamp(),
      });
      if (state.periodicBaseMs > 0) {
        const backoff = computeRefreshBackoffMs(state.periodicBaseMs, state.refreshAttempts);
        schedulePeriodicDiscovery(provider, generation, backoff);
      }
      notifySubscribers();
    }
  }

  function scheduleDiscoveryWatchCheck(
    provider: SyncProvider,
    watchPaths: readonly string[],
    generation: number,
  ) {
    const state = states.get(provider);
    if (
      !state ||
      disposed ||
      !state.watching ||
      state.strategy !== "discovery-refresh" ||
      state.generation !== generation
    ) {
      return;
    }
    clearTimeout(state.timer);
    state.cancelSleep?.();
    state.timer = setTimeout(() => {
      state.timer = undefined;
      const previous = state.running ?? Promise.resolve();
      const run = previous.then(() => runDiscoveryWatchCheck(provider, watchPaths, generation));
      state.running = run;
      void run.finally(() => {
        if (state.running === run) state.running = undefined;
      });
    }, debounceMs);
    unrefTimer(state.timer);
  }

  async function runDiscoveryWatchCheck(
    provider: SyncProvider,
    watchPaths: readonly string[],
    generation: number,
  ) {
    const state = states.get(provider);
    if (!state) return;
    const active = () =>
      !disposed &&
      state.watching &&
      state.strategy === "discovery-refresh" &&
      state.generation === generation;
    if (!active() || watchPaths.length === 0) return;

    try {
      const currentStamp = await computeStamp([...watchPaths]);
      if (!active()) return;

      // Never trigger refresh on first baseline capture or on 30-second watcher reattach when files didn't change.
      if (!state.watchBaselineReady) {
        state.watchStamp = currentStamp;
        state.watchBaselineReady = true;
        return;
      }
      if (currentStamp === state.watchStamp) {
        return;
      }

      const settled = await waitForStability(state);
      if (!settled || !active()) return;

      const afterStamp = await computeStamp([...watchPaths]);
      if (!active()) return;
      if (afterStamp !== currentStamp) {
        scheduleDiscoveryWatchCheck(provider, watchPaths, generation);
        return;
      }

      state.watchStamp = afterStamp;
      state.refreshAttempts = 0;
      await enqueueBackgroundRefresh(() =>
        runBackgroundDiscoveryRefresh(provider, generation, "watch"),
      );
    } catch (error) {
      if (active()) {
        setStatus(state, {
          phase: "error",
          diagnostic: safeDiagnostic(error, diag("auto_refresh_failed", { provider })),
          lastCheckedAt: timestamp(),
        });
        notifySubscribers();
      }
    }
  }

  function startDiscoveryWatch(
    provider: SyncProvider,
    watchPaths: readonly string[],
    generation: number,
  ) {
    const state = states.get(provider);
    if (!state || watchPaths.length === 0) return;
    const pathsCopy = [...watchPaths];
    const init = (async () => {
      try {
        const baseline = await computeStamp(pathsCopy);
        if (disposed || !state.watching || state.generation !== generation) return;
        state.watchStamp = baseline;
        state.watchBaselineReady = true;
      } catch {
        if (disposed || !state.watching || state.generation !== generation) return;
        state.watchStamp = "";
        state.watchBaselineReady = false;
      }
      if (disposed || !state.watching || state.generation !== generation) return;
      state.stop?.();
      state.stop = watchFiles(pathsCopy, () =>
        scheduleDiscoveryWatchCheck(provider, pathsCopy, generation),
      );
    })();
    const previous = state.running ?? Promise.resolve();
    const run = previous.then(() => init);
    state.running = run;
    void run.finally(() => {
      if (state.running === run) state.running = undefined;
    });
  }

  /**
   * Incremental binding & watcher reconciliation: drops stale cached diffs on source/strategy/enabled
   * transitions regardless of background mode, while keeping active watchers and periodic timers
   * untouched for providers whose effective preference + source key did not change.
   */
  function reconcileWatchers(
    preferences: ModelSyncPreferences | null,
    bindings: ReadonlyMap<SyncProvider, ProviderBinding>,
    options?: { notify?: boolean },
  ) {
    if (disposed) return;
    activeBindings = new Map(bindings);
    let changed = false;

    const fileAutoEnabled = Boolean(preferences && preferences.autoSyncMode !== "off");
    const refreshAutoEnabled = Boolean(preferences && preferences.autoRefreshEnabled);
    const allProviders = new Set<SyncProvider>([...states.keys(), ...bindings.keys()]);
    let discoveryStaggerIndex = 0;

    for (const provider of allProviders) {
      const binding = bindings.get(provider);
      const state = stateFor(provider);

      // Drop stale cached diff if the provider disappeared, was disabled, or changed strategy/source binding.
      const nextSourceKey = binding?.sourceKey ?? "";
      const nextEnabled = Boolean(binding?.enabled);
      const nextStrategy: CatalogStrategy | "" = binding?.status.strategy ?? "";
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
          state.strategy = "";
          state.watchKey = "";
          state.preferenceKey = "";
          state.fingerprint = "";
          setStatus(state, { phase: "idle", sources: [], diagnostic: undefined, counts: undefined });
          changed = true;
        }
        continue;
      }

      const defaultEnabled = binding.status.defaultEnabled;
      const strategy = binding.status.strategy;
      const prefKey = preferences
        ? providerPreferenceKey(preferences, provider, defaultEnabled, strategy)
        : "";

      if (strategy === "file-sync") {
        const shouldWatch = fileAutoEnabled && binding.status.syncable && binding.enabled;
        const watchKey = shouldWatch ? JSON.stringify(["file-sync", prefKey, binding.sourceKey]) : "";

        if (state.watchKey === watchKey && state.strategy === strategy) {
          continue;
        }

        changed = true;
        stopProviderWatch(state);
        state.strategy = strategy;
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
        } else if (
          state.status.phase === "waiting" ||
          state.status.phase === "checking" ||
          state.status.phase === "paused"
        ) {
          setStatus(state, {
            phase: "idle",
            sources: [],
            diagnostic: undefined,
          });
        }
        continue;
      }

      if (strategy === "discovery-refresh") {
        const shouldAutoRefresh = refreshAutoEnabled && binding.enabled;
        const watchPaths = binding.status.watchPaths;
        const intervalSec = binding.status.refreshIntervalSec;
        const masked = binding.status.staticOverrideMasking;
        const watchDiag = binding.status.watchDiagnostic;

        if (shouldAutoRefresh && masked) {
          const maskedKey = JSON.stringify([
            "discovery-masked",
            prefKey,
            binding.sourceKey,
            binding.status.staticOverrideModelsCount,
          ]);
          if (state.watchKey === maskedKey && state.strategy === strategy) continue;
          changed = true;
          stopProviderWatch(state);
          state.strategy = strategy;
          state.watchKey = maskedKey;
          state.preferenceKey = prefKey;
          state.defaultEnabled = defaultEnabled;
          state.watching = false;
          setStatus(state, {
            phase: "paused",
            sources: [...watchPaths],
            diagnostic: diag("static_override_masking", {
              provider,
              count: binding.status.staticOverrideModelsCount,
            }),
          });
          continue;
        }

        if (shouldAutoRefresh && watchDiag) {
          const errKey = JSON.stringify(["discovery-watch-err", prefKey, binding.sourceKey, watchDiag]);
          if (state.watchKey === errKey && state.strategy === strategy) continue;
          changed = true;
          stopProviderWatch(state);
          state.strategy = strategy;
          state.watchKey = errKey;
          state.preferenceKey = prefKey;
          state.defaultEnabled = defaultEnabled;
          state.watching = false;
          setStatus(state, {
            phase: "error",
            sources: [],
            diagnostic: watchDiag,
          });
          continue;
        }

        const hasWatch = watchPaths.length > 0;
        const hasSchedule = intervalSec > 0;
        const activeWatch = shouldAutoRefresh && (hasWatch || hasSchedule);
        const watchKey = activeWatch
          ? JSON.stringify(["discovery-refresh", prefKey, binding.sourceKey, intervalSec])
          : "";

        if (state.watchKey === watchKey && state.strategy === strategy) {
          if (activeWatch && hasSchedule) discoveryStaggerIndex += 1;
          continue;
        }

        changed = true;
        stopProviderWatch(state);
        state.strategy = strategy;
        state.watchKey = watchKey;
        state.preferenceKey = prefKey;
        state.defaultEnabled = defaultEnabled;
        state.refreshAttempts = 0;
        state.watching = activeWatch;

        if (activeWatch) {
          const generation = state.generation;
          setStatus(state, {
            phase: state.status.phase === "refreshed" ? "refreshed" : "waiting",
            sources: [...watchPaths],
            diagnostic: undefined,
          });
          if (hasWatch) {
            startDiscoveryWatch(provider, watchPaths, generation);
          }
          if (hasSchedule) {
            const baseIntervalMs = Math.max(1, intervalSec * refreshIntervalUnitMs);
            state.periodicBaseMs = baseIntervalMs;
            const staggerOffset =
              discoveryStaggerIndex * Math.min(refreshStaggerMs, Math.floor(baseIntervalMs / 4));
            discoveryStaggerIndex += 1;
            schedulePeriodicDiscovery(provider, generation, baseIntervalMs + staggerOffset);
          }
        } else if (
          state.status.phase === "waiting" ||
          state.status.phase === "checking" ||
          state.status.phase === "refreshing" ||
          state.status.phase === "paused"
        ) {
          setStatus(state, {
            phase: "idle",
            sources: [...watchPaths],
            diagnostic: undefined,
          });
        }
        continue;
      }

      // inspect-only
      if (state.watching || state.watchKey !== "" || state.strategy !== nextStrategy) {
        changed = true;
        stopProviderWatch(state);
        state.strategy = nextStrategy;
        state.watchKey = "";
        state.preferenceKey = prefKey;
        state.defaultEnabled = false;
        state.fingerprint = "";
        setStatus(state, { phase: "idle", sources: [], diagnostic: undefined });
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
        if (
          state.status.phase === "waiting" ||
          state.status.phase === "checking" ||
          state.status.phase === "refreshing" ||
          state.status.phase === "paused"
        ) {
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

    const anyBackgroundEnabled = Boolean(
      preferences && (preferences.autoSyncMode !== "off" || preferences.autoRefreshEnabled),
    );
    if (!preferences || !anyBackgroundEnabled) {
      stopAllWatchers();
      notifySubscribers();
      return;
    }

    // Keep existing watchers/timers alive while discovering updated provider bindings; reconcile incrementally.
    queueDiscoveryRefresh(preferences, settingsGeneration);
    notifySubscribers();
  }

  async function buildStatusSnapshot(
    paseo: CoordinatorPaseo,
    options?: { allowFallback?: boolean },
  ): Promise<StatusSnapshot> {
    const preferences = await readPreferencesOrNull();
    let bindings: ReadonlyMap<SyncProvider, ProviderBinding>;
    let liveSnapshot: ProviderSnapshotLike | undefined;
    try {
      const host = await readHostState(paseo, preferences);
      bindings = host.bindings;
      liveSnapshot = host.snapshot;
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
      const snapshotEntry = findSnapshotEntry(liveSnapshot, binding.status.provider);
      const fetchedAt = snapshotEntry?.fetchedAt;
      if (fetchedAt) {
        runtime.paseoFetchedAt = fetchedAt;
      }
      const modes = normalizeSnapshotModes(liveSnapshot, binding.status.provider);
      const builtinDefaultModeId = snapshotEntry?.defaultModeId;
      return {
        ...binding.status,
        ...(modes.length > 0 ? { modes } : {}),
        ...(builtinDefaultModeId !== undefined ? { builtinDefaultModeId } : {}),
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
      autoRefreshEnabled: preferences?.autoRefreshEnabled ?? false,
      defaultRefreshIntervalSec: preferences?.defaultRefreshIntervalSec ?? DEFAULT_REFRESH_INTERVAL_SEC,
      catalogVersion,
      ...(!preferences ? { settingsError: diag("invalid_settings") } : {}),
      ...(discoveryError ? { discoveryError } : {}),
      formats: registry.formats(),
      providers,
      ...(Object.keys(serializedResults).length > 0 ? { lastResults: serializedResults } : {}),
    };
  }

  function targetFileSyncProviders(
    bindings: ReadonlyMap<SyncProvider, ProviderBinding>,
    requested?: SyncProvider,
  ): SyncProvider[] {
    if (requested) return [requested];
    return [...bindings.values()]
      .filter((binding) => binding.status.strategy === "file-sync" && binding.status.syncable && !binding.status.disabledInPaseo)
      .map((binding) => binding.status.provider);
  }

  function targetDiscoveryRefreshProviders(
    bindings: ReadonlyMap<SyncProvider, ProviderBinding>,
    requested?: SyncProvider,
  ): SyncProvider[] {
    if (requested) return [requested];
    return [...bindings.values()]
      .filter((binding) => binding.status.strategy === "discovery-refresh" && binding.status.refreshable && !binding.status.disabledInPaseo)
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
        for (const provider of targetFileSyncProviders(bindings, input.provider)) {
          const prepared = await prepareProvider(config, bindings, provider, preferences);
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

        for (const provider of targetFileSyncProviders(bindings, input.provider)) {
          const binding = bindings.get(provider);
          let beforeVersion: string | undefined;
          let preRead: ValidSource | undefined;
          let fingerprint: string | undefined;

          if (
            binding &&
            binding.enabled &&
            !binding.status.disabledInPaseo &&
            binding.status.strategy === "file-sync" &&
            binding.status.syncable
          ) {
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
              const transformed = transformCatalogModels(
                source.models,
                extractTransformOptions(providerPreferences(preferences, provider)),
              );
              fingerprint = JSON.stringify(transformed.models);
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

          const prepared = await prepareProvider(latestConfig, bindings, provider, preferences, preRead);
          if (prepared.status !== "ok") {
            results.push(prepared);
            recordOutcome(provider, prepared, { kind: dryRun ? "preview" : "sync", written: false });
            continue;
          }

          const defaultEnabled = binding!.status.defaultEnabled;
          const prefKey = providerPreferenceKey(preferences, provider, defaultEnabled, "file-sync");

          const applied = await applyPrepared(paseo, provider, prepared, dryRun, async () => {
            if (disposed) return false;
            const latestPrefs = await readPreferencesOrThrow();
            if (providerPreferenceKey(latestPrefs, provider, defaultEnabled, "file-sync") !== prefKey) {
              return false;
            }
            const latestHost = await readHostState(paseo, latestPrefs);
            const actual = latestHost.bindings.get(provider);
            if (!actual?.enabled || actual.status.strategy !== "file-sync") return false;
            const currentVersion = await sourceVersion(actual);
            if (beforeVersion !== currentVersion) return false;
            const recheckPrefs = await readPreferencesOrThrow();
            return (
              !disposed &&
              providerPreferenceKey(recheckPrefs, provider, defaultEnabled, "file-sync") === prefKey
            );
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

    async refresh(paseo, input) {
      const preferences = await readPreferencesOrThrow();
      const { bindings } = await readHostState(paseo, preferences);
      lastAppliedPreferences ??= preferences;
      reconcileWatchers(preferences, bindings, { notify: false });

      const targets = targetDiscoveryRefreshProviders(bindings, input.provider);
      const results: RefreshProviderResult[] = [];
      for (const provider of targets) {
        results.push(await executeProviderRefresh(paseo, provider, "manual"));
      }
      return { results };
    },

    async clearOverride(paseo, input): Promise<ClearOverrideOutput> {
      const provider = input.provider;
      const shouldRefresh = input.refresh !== false;

      const patchOutcome = await enqueue(async () => {
        const preferences = await readPreferencesOrThrow();
        const { config, bindings } = await readHostState(paseo, preferences);
        lastAppliedPreferences ??= preferences;

        const binding = bindings.get(provider);
        if (!binding) {
          return {
            kind: "done" as const,
            result: {
              status: "skipped" as const,
              provider,
              reason: diag("provider_unavailable_for_sync"),
            },
          };
        }
        if (binding.status.disabledInPaseo) {
          return {
            kind: "done" as const,
            result: {
              status: "skipped" as const,
              provider,
              reason: diag("provider_disabled_in_paseo"),
            },
          };
        }

        const rawEntry = config.providers?.[provider];
        const clearedModelsCount = Array.isArray(rawEntry?.models) ? rawEntry.models.length : 0;
        const clearedAdditionalCount = Array.isArray(rawEntry?.additionalModels)
          ? rawEntry.additionalModels.length
          : 0;
        const hasInvalidModels = rawEntry?.models !== undefined && !Array.isArray(rawEntry.models);
        const hasInvalidAdditional =
          rawEntry?.additionalModels !== undefined && !Array.isArray(rawEntry.additionalModels);
        const needsWrite =
          clearedModelsCount > 0 ||
          clearedAdditionalCount > 0 ||
          hasInvalidModels ||
          hasInvalidAdditional;

        if (!needsWrite) {
          return {
            kind: "patched" as const,
            binding,
            preferences,
            clearedModelsCount: 0,
            clearedAdditionalCount: 0,
            written: false,
          };
        }

        let fallback = diag("clear_override_failed", { provider });
        try {
          // Only clears models & additionalModels — never modifies command, env, label, or extends.
          const patched = (await paseo.config.patch({
            providers: { [provider]: { models: [], additionalModels: [] } },
          })).config;
          fallback = diag("paseo_readback_mismatch", { provider });
          const readBackModels = readConfiguredModels(patched, provider, "models");
          const readBackAdditional = readConfiguredModels(patched, provider, "additionalModels");
          if (
            (readBackModels !== undefined && readBackModels.length > 0) ||
            (readBackAdditional !== undefined && readBackAdditional.length > 0)
          ) {
            return {
              kind: "done" as const,
              result: { status: "error" as const, provider, error: fallback },
            };
          }
          catalogVersion += 1;
          return {
            kind: "patched" as const,
            binding,
            preferences,
            clearedModelsCount,
            clearedAdditionalCount,
            written: true,
          };
        } catch (error) {
          return {
            kind: "done" as const,
            result: {
              status: "error" as const,
              provider,
              error: safeDiagnostic(error, fallback),
            },
          };
        }
      });

      if (patchOutcome.kind === "done") {
        notifySubscribers();
        return patchOutcome.result;
      }

      let refreshResult: RefreshProviderResult | undefined;
      if (
        shouldRefresh &&
        patchOutcome.binding.status.strategy === "discovery-refresh" &&
        patchOutcome.binding.enabled
      ) {
        refreshResult = await executeProviderRefresh(paseo, provider, "clear-override");
      } else if (patchOutcome.written) {
        lastResults.delete(provider);
      }

      // Reconcile watchers against the cleared config so a previously paused provider resumes automatically.
      try {
        const latestPrefs = await readPreferencesOrNull();
        const latestHost = await readHostState(paseo, latestPrefs);
        reconcileWatchers(latestPrefs, latestHost.bindings, { notify: false });
      } catch {
        // Non-fatal: subscribers still receive the clear outcome.
      }
      notifySubscribers();

      return {
        status: "ok",
        provider,
        clearedModelsCount: patchOutcome.clearedModelsCount,
        clearedAdditionalCount: patchOutcome.clearedAdditionalCount,
        written: patchOutcome.written,
        ...(refreshResult ? { refreshResult } : {}),
      };
    },

    applyCatalogEdits(paseo, input): Promise<ApplyCatalogEditsOutput> {
      const provider = input.provider;
      return enqueue(async (): Promise<ApplyCatalogEditsOutput> => {
        const preferences = await readPreferencesOrThrow();
        const { config, bindings, snapshot } = await readHostState(paseo, preferences);
        lastAppliedPreferences ??= preferences;
        reconcileWatchers(preferences, bindings, { notify: false });

        const binding = bindings.get(provider);
        if (!binding) {
          return { status: "skipped", provider, reason: diag("provider_unavailable_for_sync") };
        }
        if (binding.status.disabledInPaseo) {
          return { status: "skipped", provider, reason: diag("provider_disabled_in_paseo") };
        }

        if (binding.status.managedByCodexDirect) {
          let applied: SyncProviderResult;
          try {
            if (!ports.applyCodexDirectCatalog) throw new Error("Codex Direct catalog publisher unavailable");
            const current = readConfiguredModels(config, provider, "models");
            const written = await ports.applyCodexDirectCatalog();
            const latest = (await paseo.config.get()).config;
            const effective = readConfiguredModels(latest, provider, "models") ?? [];
            const diff = diffModels(current, effective);
            if (written) catalogVersion += 1;
            applied = { status: "ok", provider, sources: [], models: diff.models, counts: diff.counts, written };
          } catch (error) {
            const code = error instanceof Error && error.message.includes("隐藏了所有模型")
              ? "empty_source_paused" : "paseo_write_failed";
            applied = { status: "error", provider, error: diag(code, { provider }) };
          }
          recordOutcome(provider, applied, { kind: "sync", written: applied.status === "ok" && applied.written });
          notifySubscribers();
          return applied;
        }

        const hasResolvableFileSource =
          binding.status.strategy === "file-sync" &&
          binding.enabled &&
          binding.status.syncable &&
          binding.status.sourceOrigin !== "unresolved" &&
          binding.status.sourceOrigin !== "none";

        let baseModels: PaseoModel[] | undefined;
        let sources: string[] = [];
        let fingerprint: string | undefined;
        let usedFileSource = false;

        let fallback = diag("paseo_read_failed", { provider });
        try {
          const current = readConfiguredModels(config, provider, "models");
          const additional = readConfiguredModels(config, provider, "additionalModels") ?? [];

          if (hasResolvableFileSource) {
            fallback = diag("file_read_failed", { path: await fallbackSourcePath(binding, provider) });
            const source = await binding.read();
            if (source.ok) {
              baseModels = source.models;
              sources = source.sources;
              usedFileSource = true;
            } else if (source.error.code !== "file_missing") {
              const errItem: SyncProviderResult = { status: "error", provider, error: source.error };
              recordOutcome(provider, errItem, { kind: "sync", written: false });
              notifySubscribers();
              return errItem;
            }
          }

          if (!baseModels) {
            const configuredEffective = mergeCatalogModels(current ?? [], additional);
            const liveBase =
              configuredEffective.length > 0
                ? configuredEffective
                : normalizeSnapshotModels(snapshot, provider);

            const removeSet = new Set(input.removeModelIds ?? []);
            const filtered = removeSet.size > 0
              ? liveBase.filter((model) => !removeSet.has(model.id))
              : [...liveBase];

            if (input.restoreModels && input.restoreModels.length > 0) {
              const presentIds = new Set(filtered.map((model) => model.id));
              for (const model of input.restoreModels) {
                if (!presentIds.has(model.id)) {
                  presentIds.add(model.id);
                  filtered.push(model);
                }
              }
            }
            baseModels = filtered;
          }

          const pref = providerPreferences(preferences, provider);
          const transformed = transformCatalogModels(baseModels, extractTransformOptions(pref));
          if (usedFileSource) {
            fingerprint = JSON.stringify(transformed.models);
          }

          fallback = diag("paseo_read_failed", { provider });
          const diff = diffModels(current, toPaseoCatalog(transformed.models), additional);
          const prepared: Extract<PreparedProvider, { status: "ok" }> = {
            status: "ok",
            models: diff.next,
            needsWrite: !sameModels(current ?? [], diff.next) || additional.length > 0,
            result: {
              status: "ok",
              provider,
              sources,
              models: diff.models,
              counts: diff.counts,
              ...(diff.reordered ? { reordered: true } : {}),
              ...(additional.length > 0 ? { clearsAdditionalModels: true } : {}),
              ...(transformed.dedupedCount > 0 ? { dedupedCount: transformed.dedupedCount } : {}),
            },
          };

          const applied = await applyPrepared(paseo, provider, prepared, false);
          recordOutcome(provider, applied, {
            kind: "sync",
            written: applied.status === "ok" && applied.written,
            sourceFingerprint: fingerprint,
          });

          if (applied.status === "ok" && applied.written) {
            try {
              const latestHost = await readHostState(paseo, preferences);
              reconcileWatchers(preferences, latestHost.bindings, { notify: false });
            } catch {
              // Non-fatal: subscribers still receive the apply outcome.
            }
          }

          notifySubscribers();
          return applied;
        } catch (error) {
          const errItem: SyncProviderResult = {
            status: "error",
            provider,
            error: safeDiagnostic(error, fallback),
          };
          recordOutcome(provider, errItem, { kind: "sync", written: false });
          notifySubscribers();
          return errItem;
        }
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
        refreshQueueTail,
        ...[...states.values()].map((state) => state.running),
        ...[...states.values()].map((state) => state.refreshInFlight),
      ]);
    },
  };
}
