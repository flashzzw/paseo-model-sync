import {
  evaluateManualCatalogDrift,
  type ManualCatalogDrift,
} from "../shared/catalog-transform";
import { hasPreviewChanges, type ModelChangeKind, type PaseoModel, type PreviewModel } from "../shared/model";
import type {
  CachedProviderResult,
  HostPlatform,
  SourceFormatDescriptor,
  StatusSnapshot,
  SyncProviderStatus,
} from "../shared/rpc";
import {
  DEFAULT_REFRESH_INTERVAL_SEC,
  effectiveRefreshIntervalSec,
  isProviderSyncEnabled,
  providerPreferences,
  type CatalogStrategy,
  type ModelSortMode,
  type ModelSyncPreferences,
  type SourceFormatId,
  type SyncProvider,
} from "../shared/settings";
import { summarizeCatalogCounts, type ProviderCatalogState } from "./catalog";
import type { TranslateFn } from "./diagnostics";
import { describeProviderOutcome, phaseTone, type ProviderOperationEntry, type StatusTone } from "./format";

export type RosterGroupKind = "fileSync" | "discoveryRefresh" | "inspectOnly" | "disabledInPaseo";
export type DiffFilterKind = "all" | ModelChangeKind;

export interface ProviderRowViewModel {
  readonly status: SyncProviderStatus;
  readonly provider: SyncProvider;
  /** Synchronously merged with local `settings.values` so strategy & switches never bounce on save. */
  readonly effectiveStrategy: CatalogStrategy;
  readonly effectiveEnabled: boolean;
  readonly effectiveSourceFormat?: SourceFormatId;
  readonly effectiveSourcePath?: string;
  readonly effectiveRefreshIntervalSec: number;
  readonly effectiveWatchPathsOverride?: readonly string[];
  readonly effectiveModelSortMode: ModelSortMode;
  readonly effectiveModelOrder?: readonly string[];
  readonly effectiveModelThinkingDefaults?: Readonly<Record<string, string>>;
  readonly effectiveDefaultModeId?: string;
  readonly effectiveReviewModelId?: string;
  readonly effectiveCustomModels: readonly PaseoModel[];
  readonly effectiveExcludedModels: readonly PaseoModel[];
  readonly manualCatalogDrift: ManualCatalogDrift;
  readonly effectiveStaticOverrideMasking: boolean;
  readonly group: RosterGroupKind;
  readonly needsAttention: boolean;
  readonly dotTone: StatusTone;
  readonly catalog?: ProviderCatalogState;
  readonly operation?: ProviderOperationEntry;
}

export interface WorkspaceRoster {
  readonly all: ProviderRowViewModel[];
  readonly fileSync: ProviderRowViewModel[];
  readonly discoveryRefresh: ProviderRowViewModel[];
  readonly inspectOnly: ProviderRowViewModel[];
  readonly disabledInPaseo: ProviderRowViewModel[];
  readonly activeFileSyncIds: SyncProvider[];
  readonly activeDiscoveryRefreshIds: SyncProvider[];
  readonly maskedProviders: ProviderRowViewModel[];
  readonly totalEffectiveModels: number;
}

/** Direct can recover its unavailable upstream through an explicit refresh. */
export function canManuallyRefreshProvider(row: ProviderRowViewModel | undefined): boolean {
  return Boolean(row?.status.refreshable &&
    (row.status.managedByCodexDirect ||
      (row.effectiveStrategy === "discovery-refresh" && row.effectiveEnabled && !row.status.disabledInPaseo)));
}

export interface PendingBatchPreview {
  readonly providers: SyncProvider[];
  readonly added: number;
  readonly changed: number;
  readonly removed: number;
}

export type SyncConfirmationEvaluation =
  | { required: false }
  | {
      required: true;
      reason: "unpreviewed" | "destructive";
      targets: SyncProvider[];
      removed: number;
      clearsOverlay: boolean;
      emptiesCatalog: boolean;
    };

export interface OverridePathValidation {
  readonly sourcePath?: string;
  readonly issue?: "required" | "absolute" | "format";
}

export interface WatchPathsValidation {
  readonly paths: string[];
  readonly invalidPath?: string;
}

const KNOWN_BUILTIN_LABELS = new Set([
  "claude",
  "codex",
  "opencode",
  "pi",
  "omp",
  "copilot",
  "antigravity",
]);

export function resolveProviderLabel(
  status: Pick<SyncProviderStatus, "provider" | "label">,
  t: TranslateFn,
): string {
  if (status.label?.trim()) return status.label.trim();
  if (KNOWN_BUILTIN_LABELS.has(status.provider)) return t(`providers.${status.provider}`);
  return status.provider;
}

function looksLikeAbsolutePath(value: string, platform: HostPlatform): boolean {
  if (value.includes("\0") || /^[/\\]{2}[.?][/\\]/.test(value)) return false;
  return (
    value.startsWith("~/") ||
    value.startsWith("/") ||
    (platform === "win32" && value.startsWith("~\\")) ||
    /^[a-zA-Z]:[/\\]/.test(value) ||
    /^\\\\[^\\]+\\[^\\]+/.test(value)
  );
}

/**
 * Pure Workspace State derivation: merges live server StatusSnapshot with local settings.values
 * synchronously (eliminating switch & strategy flicker) and partitions agents into 4 roster groups.
 */
export function deriveWorkspaceRoster(
  snapshot: StatusSnapshot | undefined,
  preferences: ModelSyncPreferences | undefined,
  catalogs: Readonly<Record<SyncProvider, ProviderCatalogState>>,
  resultsByProvider: Partial<Record<SyncProvider, ProviderOperationEntry>>,
): WorkspaceRoster {
  const providers = snapshot?.providers ?? [];
  const all: ProviderRowViewModel[] = [];
  const fileSync: ProviderRowViewModel[] = [];
  const discoveryRefresh: ProviderRowViewModel[] = [];
  const inspectOnly: ProviderRowViewModel[] = [];
  const disabledInPaseo: ProviderRowViewModel[] = [];
  const activeFileSyncIds: SyncProvider[] = [];
  const activeDiscoveryRefreshIds: SyncProvider[] = [];
  const maskedProviders: ProviderRowViewModel[] = [];

  for (const status of providers) {
    const provider = status.provider;
    const pref = preferences ? providerPreferences(preferences, provider) : undefined;
    const effectiveSourceFormat = pref?.sourceFormat ?? status.sourceFormat;
    const effectiveSourcePath = pref?.sourcePath;

    const effectiveStrategy: CatalogStrategy = status.managedByCodexDirect
      ? status.strategy
      : pref?.strategy ??
        (pref?.sourceFormat !== undefined || pref?.sourcePath !== undefined
          ? "file-sync"
          : status.strategy);

    const effectiveRefreshIntervalSecValue = preferences
      ? effectiveRefreshIntervalSec(preferences, provider)
      : status.refreshIntervalSec ?? DEFAULT_REFRESH_INTERVAL_SEC;

    const effectiveWatchPathsOverride = pref?.watchPaths;
    const effectiveModelSortMode: ModelSortMode = pref?.modelSortMode ?? "source";
    const effectiveModelOrder = pref?.modelOrder;
    const effectiveModelThinkingDefaults = pref?.modelThinkingDefaults;
    const effectiveDefaultModeId = pref?.defaultModeId;
    const effectiveReviewModelId = pref?.reviewModelId;
    const effectiveCustomModels = pref?.customModels ?? [];
    const effectiveExcludedModels = pref?.excludedModels ?? [];
    const effectiveSyncable =
      effectiveStrategy === "file-sync" && (status.syncable || effectiveSourceFormat !== undefined);
    const effectiveRefreshable = effectiveStrategy === "discovery-refresh";

    const effectiveDefaultEnabled =
      effectiveStrategy === status.strategy
        ? status.defaultEnabled
        : effectiveStrategy === "inspect-only"
          ? false
          : status.availableInPaseo;

    const effectiveEnabled =
      !status.disabledInPaseo &&
      (effectiveSyncable || effectiveRefreshable) &&
      (preferences
        ? isProviderSyncEnabled(preferences, provider, effectiveDefaultEnabled)
        : status.enabled);

    const catalog = catalogs[provider];
    const manualCatalogDrift =
      !status.disabledInPaseo && catalog
        ? evaluateManualCatalogDrift(
            catalog.effectiveModels,
            effectiveCustomModels,
            effectiveExcludedModels,
            effectiveModelThinkingDefaults,
          )
        : {
            hasDrift: false,
            missingCustomIds: [],
            outdatedCustomIds: [],
            presentExcludedIds: [],
          };
    const staticModelsCount =
      catalog?.configured.state === "configured"
        ? catalog.configured.models.length
        : status.staticOverrideModelsCount;
    const effectiveStaticOverrideMasking =
      !status.disabledInPaseo && effectiveStrategy === "discovery-refresh" && staticModelsCount > 0;

    const group: RosterGroupKind = status.disabledInPaseo
      ? "disabledInPaseo"
      : effectiveStrategy === "file-sync"
        ? "fileSync"
        : effectiveStrategy === "discovery-refresh"
          ? "discoveryRefresh"
          : "inspectOnly";

    const operation = resultsByProvider[provider];
    const phase = status.runtime.phase;
    const needsAttention =
      !status.disabledInPaseo &&
      (effectiveStaticOverrideMasking ||
        (effectiveStrategy === "file-sync" &&
          (status.sourceOrigin === "unresolved" || phase === "error" || phase === "paused")) ||
        (effectiveStrategy === "discovery-refresh" &&
          (status.watchDiagnostic !== undefined || phase === "error" || phase === "paused")));

    const dotTone: StatusTone = status.disabledInPaseo
      ? "muted"
      : catalog?.sourceKind === "invalid"
        ? "danger"
        : effectiveStaticOverrideMasking
          ? "warning"
          : effectiveStrategy === "file-sync" && status.sourceOrigin === "unresolved"
            ? "warning"
            : effectiveStrategy === "discovery-refresh" && status.watchDiagnostic !== undefined
              ? "danger"
              : effectiveStrategy === "inspect-only"
                ? "muted"
                : operation && operation.result.status === "error"
                  ? "danger"
                  : phaseTone(phase, effectiveEnabled);

    const row: ProviderRowViewModel = {
      status,
      provider,
      effectiveStrategy,
      effectiveEnabled,
      effectiveSourceFormat,
      effectiveSourcePath,
      effectiveRefreshIntervalSec: effectiveRefreshIntervalSecValue,
      effectiveWatchPathsOverride,
      effectiveModelSortMode,
      effectiveModelOrder,
      effectiveModelThinkingDefaults,
      effectiveDefaultModeId,
      effectiveReviewModelId,
      effectiveCustomModels,
      effectiveExcludedModels,
      manualCatalogDrift,
      effectiveStaticOverrideMasking,
      group,
      needsAttention,
      dotTone,
      catalog,
      operation,
    };

    all.push(row);
    if (effectiveStaticOverrideMasking) {
      maskedProviders.push(row);
    }

    if (group === "disabledInPaseo") {
      disabledInPaseo.push(row);
    } else if (group === "fileSync") {
      fileSync.push(row);
      if (effectiveEnabled && effectiveSyncable) activeFileSyncIds.push(provider);
    } else if (group === "discoveryRefresh") {
      discoveryRefresh.push(row);
      if (effectiveEnabled) activeDiscoveryRefreshIds.push(provider);
    } else {
      inspectOnly.push(row);
    }
  }

  const counts = summarizeCatalogCounts(catalogs, providers.map((item) => item.provider));
  return {
    all,
    fileSync,
    discoveryRefresh,
    inspectOnly,
    disabledInPaseo,
    activeFileSyncIds,
    activeDiscoveryRefreshIds,
    maskedProviders,
    totalEffectiveModels: counts.effectiveCount,
  };
}

export function filterRosterRows(
  rows: readonly ProviderRowViewModel[],
  query: string,
  t: TranslateFn,
): ProviderRowViewModel[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...rows];
  return rows.filter((row) => {
    const label = resolveProviderLabel(row.status, t).toLowerCase();
    if (label.includes(needle)) return true;
    if (row.provider.toLowerCase().includes(needle)) return true;
    if (row.effectiveStrategy.toLowerCase().includes(needle)) return true;
    if (row.effectiveSourceFormat?.toLowerCase().includes(needle)) return true;
    if (row.status.baseProvider?.toLowerCase().includes(needle)) return true;
    return false;
  });
}

/**
 * Hydrates client-side diff map from server `StatusSnapshot.lastResults` without overwriting
 * newer interactive results already captured in the active session.
 */
export function mergeServerCachedResults(
  current: Partial<Record<SyncProvider, ProviderOperationEntry>>,
  serverCached: Readonly<Record<SyncProvider, CachedProviderResult>> | undefined,
): Partial<Record<SyncProvider, ProviderOperationEntry>> {
  if (!serverCached) return current;
  let changed = false;
  const next = { ...current };

  for (const [provider, cached] of Object.entries(serverCached)) {
    const updatedAt = Date.parse(cached.at);
    const ts = Number.isNaN(updatedAt) ? 0 : updatedAt;
    const existing = next[provider];
    if (existing && existing.updatedAt >= ts) continue;

    if (cached.kind === "preview") {
      next[provider] = { kind: "preview", dryRun: true, result: cached.result, updatedAt: ts };
    } else if (cached.kind === "sync") {
      next[provider] = { kind: "sync", dryRun: false, result: cached.result, updatedAt: ts };
    } else {
      next[provider] = { kind: "refresh", dryRun: false, result: cached.result, updatedAt: ts };
    }
    changed = true;
  }

  return changed ? next : current;
}

/**
 * Evaluates whether a manual file-sync click requires lightweight confirmation:
 * - Already previewed with zero removals / zero overlay clear / non-empty source → direct apply.
 * - Unpreviewed target(s) → confirm before replacing Paseo models.
 * - Previewed target(s) with removed models, additionalModels cleanup, or empty catalog → confirm.
 */
export function evaluateSyncConfirmation(
  targets: readonly SyncProvider[],
  resultsByProvider: Partial<Record<SyncProvider, ProviderOperationEntry>>,
): SyncConfirmationEvaluation {
  if (targets.length === 0) return { required: false };

  let anyUnpreviewed = false;
  let removed = 0;
  let clearsOverlay = false;
  let emptiesCatalog = false;

  for (const provider of targets) {
    const entry = resultsByProvider[provider];
    const isFreshPreview = entry !== undefined && (entry.kind === "preview" || entry.dryRun);
    if (!isFreshPreview || entry.result.status !== "ok") {
      anyUnpreviewed = true;
      continue;
    }
    const ok = entry.result;
    removed += ok.counts.removed;
    if ("clearsAdditionalModels" in ok && ok.clearsAdditionalModels) clearsOverlay = true;
    if (ok.models.filter((item) => item.change !== "removed").length === 0) {
      emptiesCatalog = true;
    }
  }

  if (removed > 0 || clearsOverlay || emptiesCatalog) {
    return {
      required: true,
      reason: "destructive",
      targets: [...targets],
      removed,
      clearsOverlay,
      emptiesCatalog,
    };
  }

  if (anyUnpreviewed) {
    return {
      required: true,
      reason: "unpreviewed",
      targets: [...targets],
      removed: 0,
      clearsOverlay: false,
      emptiesCatalog: false,
    };
  }

  return { required: false };
}

/**
 * Computes the summary for the compact "Apply all pending changes" bar above the roster when
 * a batch file-sync preview produced unapplied diffs across one or more agents.
 */
export function summarizePendingBatchPreview(
  batchProviders: readonly SyncProvider[] | null,
  resultsByProvider: Partial<Record<SyncProvider, ProviderOperationEntry>>,
): PendingBatchPreview | null {
  if (!batchProviders || batchProviders.length === 0) return null;

  const pending: SyncProvider[] = [];
  let added = 0;
  let changed = 0;
  let removed = 0;

  for (const provider of batchProviders) {
    const entry = resultsByProvider[provider];
    if (!entry || entry.result.status !== "ok") continue;
    const outcome = describeProviderOutcome(entry);
    if (!outcome.isPreview || !hasPreviewChanges(entry.result)) continue;
    pending.push(provider);
    added += entry.result.counts.added;
    changed += entry.result.counts.changed;
    removed += entry.result.counts.removed;
  }

  if (pending.length === 0) return null;
  return { providers: pending, added, changed, removed };
}

/**
 * Pure client-side path hint validation driven entirely by server-provided SourceFormatDescriptor.
 * Authoritative validation still runs on the server host.
 */
export function validateOverridePathHint(
  rawValue: string,
  descriptor: SourceFormatDescriptor | undefined,
  platform: HostPlatform = "linux",
): OverridePathValidation {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    if (descriptor && !descriptor.hasDefaultPath) {
      return { issue: "required" };
    }
    return {};
  }

  if (!looksLikeAbsolutePath(trimmed, platform)) {
    return { sourcePath: trimmed, issue: "absolute" };
  }

  if (descriptor && descriptor.extensions.length > 0) {
    const lower = trimmed.toLowerCase();
    const matchesExt = descriptor.extensions.some((ext) => lower.endsWith(ext.toLowerCase()));
    if (!matchesExt) {
      return { sourcePath: trimmed, issue: "format" };
    }
  }

  return { sourcePath: trimmed };
}

/**
 * Parses and validates optional discovery trigger watch paths entered in the UI (separated by
 * newline, semicolon, or comma). Authoritative validation still runs on the server host.
 */
export function validateWatchPathsInput(
  rawText: string,
  platform: HostPlatform = "linux",
): WatchPathsValidation {
  const items = rawText
    .split(/[\r\n,;]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  const unique: string[] = [];
  for (const item of items) {
    if (!looksLikeAbsolutePath(item, platform)) {
      return { paths: [], invalidPath: item };
    }
    if (!unique.includes(item)) {
      unique.push(item);
    }
  }
  return { paths: unique };
}

export function filterDiffModels(
  models: readonly PreviewModel[],
  query: string,
  filterKind: DiffFilterKind,
  showUnchanged: boolean,
): PreviewModel[] {
  const needle = query.trim().toLowerCase();
  return models.filter((item) => {
    if (filterKind !== "all" && item.change !== filterKind) return false;
    if (filterKind === "all" && !showUnchanged && item.change === "unchanged" && !needle) {
      return false;
    }
    if (!needle) return true;
    const { model } = item;
    if (model.label.toLowerCase().includes(needle)) return true;
    if (model.id.toLowerCase().includes(needle)) return true;
    if (model.description?.toLowerCase().includes(needle)) return true;
    if (
      model.thinkingOptions?.some(
        (opt) => opt.label.toLowerCase().includes(needle) || opt.id.toLowerCase().includes(needle),
      )
    ) {
      return true;
    }
    return false;
  });
}

export function shouldAutoExpandSourcePanel(status: SyncProviderStatus): boolean {
  if (status.strategy === "inspect-only") return true;
  if (status.strategy === "file-sync") {
    return (
      !status.syncable ||
      status.sourceOrigin === "unresolved" ||
      status.sourceDiagnostic !== undefined ||
      status.runtime.phase === "error"
    );
  }
  return status.watchDiagnostic !== undefined || status.runtime.phase === "error";
}
