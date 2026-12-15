import { homedir } from "node:os";
import { isCodexDirectProfile } from "../codex-direct";
import { diag, type Diagnostic } from "../../shared/diagnostics";
import type { SourceFormatDescriptor, SyncProviderStatus } from "../../shared/rpc";
import {
  DEFAULT_REFRESH_INTERVAL_SEC,
  effectiveRefreshIntervalSec,
  isProviderSyncEnabled,
  providerIdSchema,
  providerPreferences,
  type CatalogStrategy,
  type ModelSyncPreferences,
  type SourceFormatId,
  type SyncProvider,
} from "../../shared/settings";
import { antigravityDefaultWatchPaths, antigravityMagpieSourceAdapter } from "./antigravity";
import { claudeSourceAdapter } from "./claude";
import { codexSourceAdapter } from "./codex";
import { validateAbsolutePath, type ModelSourceResult } from "./io";
import { ompSourceAdapter } from "./omp";
import { opencodeSourceAdapter } from "./opencode";
import { paseoModelsJsonSourceAdapter } from "./paseo-json";
import { piSourceAdapter } from "./pi";
import type { LaunchEntry, ResolvedSource, SourceFormatAdapter } from "./types";

export const BUILTIN_PASEO_PROVIDERS = [
  "claude",
  "codex",
  "opencode",
  "pi",
  "omp",
  "copilot",
] as const;

const BUILTIN_ORDER = new Map<string, number>(BUILTIN_PASEO_PROVIDERS.map((id, idx) => [id, idx]));

export const DEFAULT_SOURCE_ADAPTERS: readonly SourceFormatAdapter[] = [
  claudeSourceAdapter,
  codexSourceAdapter,
  opencodeSourceAdapter,
  piSourceAdapter,
  ompSourceAdapter,
  antigravityMagpieSourceAdapter,
  paseoModelsJsonSourceAdapter,
];

export interface ProviderAvailabilityEntry {
  provider: string;
  available: boolean;
}

export interface ProviderBinding {
  status: Omit<SyncProviderStatus, "runtime">;
  enabled: boolean;
  sourceKey: string;
  paths(): Promise<string[]>;
  read(): Promise<ModelSourceResult>;
}

export interface ResolveProvidersInput {
  configProviders?: Readonly<Record<string, LaunchEntry>>;
  availableProviders?: readonly ProviderAvailabilityEntry[];
  preferences: ModelSyncPreferences | null;
  home?: string;
  platform?: NodeJS.Platform;
  env?: Readonly<Record<string, string | undefined>>;
}

export interface SourceRegistry {
  formats(): SourceFormatDescriptor[];
  format(id: SourceFormatId): SourceFormatAdapter | undefined;
  resolveProviders(input: ResolveProvidersInput): Map<SyncProvider, ProviderBinding>;
}

function walkLaunchChain(
  config: ReadonlyMap<string, LaunchEntry>,
  provider: SyncProvider,
): { chain: LaunchEntry[]; baseProvider?: SyncProvider } {
  const seen = new Set<string>();
  const chain: LaunchEntry[] = [];
  let id: string | undefined = provider;
  let lastValidBase: SyncProvider | undefined;

  while (id && !seen.has(id)) {
    seen.add(id);
    const entry = config.get(id);
    if (entry) chain.push(entry);
    if (BUILTIN_ORDER.has(id) || id === "acp") {
      lastValidBase = id;
      if (BUILTIN_ORDER.has(id)) break;
    }
    const next = typeof entry?.extends === "string" ? entry.extends : undefined;
    if (next && !seen.has(next)) {
      if (BUILTIN_ORDER.has(next) || next === "acp") lastValidBase = next;
    }
    id = next;
  }

  return { chain, baseProvider: lastValidBase };
}

function sortOrderKey(
  id: SyncProvider,
  entry: LaunchEntry | undefined,
): { hasOrder: number; order: number; builtinRank: number; id: string } {
  const order = typeof entry?.order === "number" && Number.isFinite(entry.order) ? entry.order : undefined;
  const builtinRank = BUILTIN_ORDER.get(id) ?? Number.MAX_SAFE_INTEGER;
  return {
    hasOrder: order === undefined ? 1 : 0,
    order: order ?? 0,
    builtinRank,
    id,
  };
}

function compareProviders(
  a: SyncProvider,
  b: SyncProvider,
  config: ReadonlyMap<string, LaunchEntry>,
): number {
  const ka = sortOrderKey(a, config.get(a));
  const kb = sortOrderKey(b, config.get(b));
  if (ka.hasOrder !== kb.hasOrder) return ka.hasOrder - kb.hasOrder;
  if (ka.order !== kb.order) return ka.order - kb.order;
  if (ka.builtinRank !== kb.builtinRank) return ka.builtinRank - kb.builtinRank;
  return ka.id.localeCompare(kb.id);
}

function countConfiguredArray(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function resolveWatchPaths(options: {
  provider: SyncProvider;
  overrideWatchPaths: readonly string[] | undefined;
  home: string;
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
}): {
  paths: string[];
  origin: SyncProviderStatus["watchPathsOrigin"];
  diagnostic?: Diagnostic;
} {
  const { provider, overrideWatchPaths, home, env, platform } = options;
  if (overrideWatchPaths !== undefined) {
    const validated: string[] = [];
    for (const rawPath of overrideWatchPaths) {
      const normalized = validateAbsolutePath(rawPath, home, platform);
      if (!normalized) {
        return {
          paths: [],
          origin: "override",
          diagnostic: diag("watch_path_not_absolute", { path: rawPath }),
        };
      }
      if (!validated.includes(normalized)) {
        validated.push(normalized);
      }
    }
    return { paths: validated, origin: "override" };
  }

  if (provider === "antigravity") {
    return {
      paths: antigravityDefaultWatchPaths(home, env, platform),
      origin: "default",
    };
  }

  return { paths: [], origin: "none" };
}

/**
 * Deep Source Registry module: owns all Source Format adapters, dual-track Catalog Strategy
 * resolution (`file-sync` vs `discovery-refresh` vs `inspect-only`), static override conflict
 * inspection, deterministic provider ordering, and fail-closed source/watch path resolution.
 */
export function createSourceRegistry(
  adapters: readonly SourceFormatAdapter[] = DEFAULT_SOURCE_ADAPTERS,
): SourceRegistry {
  const byId = new Map<SourceFormatId, SourceFormatAdapter>();
  const byBaseProvider = new Map<string, SourceFormatAdapter>();
  const byProviderId = new Map<string, SourceFormatAdapter>();
  const byFileSyncFallbackId = new Map<string, SourceFormatAdapter>();

  for (const adapter of adapters) {
    byId.set(adapter.descriptor.id, adapter);
    for (const base of adapter.autoBindBaseProviders ?? []) {
      byBaseProvider.set(base, adapter);
    }
    for (const pid of adapter.autoBindProviderIds ?? []) {
      byProviderId.set(pid, adapter);
    }
    for (const pid of adapter.fileSyncFallbackProviderIds ?? []) {
      byFileSyncFallbackId.set(pid, adapter);
    }
  }

  return {
    formats() {
      return adapters.map((adapter) => ({
        ...adapter.descriptor,
        extensions: [...adapter.descriptor.extensions],
      }));
    },

    format(id) {
      return byId.get(id);
    },

    resolveProviders({
      configProviders = {},
      availableProviders = [],
      preferences,
      home = homedir(),
      platform = process.platform,
      env = process.env,
    }) {
      const configMap = new Map<string, LaunchEntry>(Object.entries(configProviders));
      const knownAvailableIds = availableProviders.map((entry) => entry.provider);
      const availableSet = new Set(
        availableProviders.filter((entry) => entry.available).map((entry) => entry.provider),
      );

      const candidateIds: SyncProvider[] = [];
      for (const candidate of new Set([...configMap.keys(), ...knownAvailableIds])) {
        if (!providerIdSchema.safeParse(candidate).success) continue;
        candidateIds.push(candidate);
      }

      candidateIds.sort((a, b) => compareProviders(a, b, configMap));

      const result = new Map<SyncProvider, ProviderBinding>();
      for (const provider of candidateIds) {
        const entry = configMap.get(provider);
        const { chain, baseProvider } = walkLaunchChain(configMap, provider);
        const disabledInPaseo = entry?.enabled === false;
        const availableInPaseo = availableSet.has(provider);
        const builtin = BUILTIN_ORDER.has(provider);
        const label = typeof entry?.label === "string" && entry.label.trim() ? entry.label.trim() : undefined;
        const order = typeof entry?.order === "number" && Number.isFinite(entry.order) ? entry.order : undefined;

        const pref = preferences ? providerPreferences(preferences, provider) : undefined;
        const overrideFormatId = pref?.sourceFormat;
        const overridePath = pref?.sourcePath;

        const autoAdapter =
          (baseProvider ? byBaseProvider.get(baseProvider) : undefined) ??
          byProviderId.get(provider);
        const managedProfile = isCodexDirectProfile(provider, entry);
        const defaultStrategy: CatalogStrategy = managedProfile ? "inspect-only" : autoAdapter ? "file-sync" : "discovery-refresh";

        // Strategy precedence: explicit `strategy` override > legacy explicit `sourceFormat`/`sourcePath` > defaultStrategy.
        let strategy: CatalogStrategy;
        let strategyOrigin: SyncProviderStatus["strategyOrigin"];
        if (managedProfile) {
          strategy = "inspect-only";
          strategyOrigin = "auto";
        } else if (pref?.strategy !== undefined) {
          strategy = pref.strategy;
          strategyOrigin = "override";
        } else if (overrideFormatId !== undefined || overridePath !== undefined) {
          strategy = "file-sync";
          strategyOrigin = defaultStrategy === "file-sync" ? "auto" : "override";
        } else {
          strategy = defaultStrategy;
          strategyOrigin = "auto";
        }

        const staticOverrideModelsCount = countConfiguredArray(entry?.models);
        const staticOverrideAdditionalCount = countConfiguredArray(entry?.additionalModels);
        const staticOverrideMasking = strategy === "discovery-refresh" && staticOverrideModelsCount > 0;

        let adapter: SourceFormatAdapter | undefined;
        let sourceFormatOrigin: SyncProviderStatus["sourceFormatOrigin"] = "none";
        let resolved: ResolvedSource | undefined;

        if (strategy === "file-sync") {
          if (overrideFormatId !== undefined) {
            sourceFormatOrigin = "override";
            adapter = byId.get(overrideFormatId);
            if (!adapter) {
              resolved = {
                origin: "unresolved",
                key: JSON.stringify(["unknown-format", overrideFormatId]),
                error: diag("source_format_unknown", { format: overrideFormatId }),
              };
            }
          } else {
            adapter = autoAdapter ?? byFileSyncFallbackId.get(provider);
            if (adapter) {
              sourceFormatOrigin = "auto";
            } else {
              resolved = {
                origin: "unresolved",
                key: JSON.stringify(["unbound", provider]),
                error: diag("source_unbound"),
              };
            }
          }

          if (adapter) {
            resolved = adapter.locate({ home, platform, env, chain, overridePath });
          }
        }

        const syncable = strategy === "file-sync" && sourceFormatOrigin !== "none";
        const refreshable = managedProfile || strategy === "discovery-refresh";

        const watchInfo =
          strategy === "discovery-refresh"
            ? resolveWatchPaths({
                provider,
                overrideWatchPaths: pref?.watchPaths,
                home,
                env,
                platform,
              })
            : { paths: [] as string[], origin: "none" as const, diagnostic: undefined };

        const refreshIntervalOrigin: SyncProviderStatus["refreshIntervalOrigin"] =
          pref?.refreshIntervalSec !== undefined ? "override" : "global";
        const refreshIntervalSec = preferences
          ? effectiveRefreshIntervalSec(preferences, provider)
          : DEFAULT_REFRESH_INTERVAL_SEC;

        const defaultEnabled =
          strategy === "file-sync"
            ? syncable && (availableInPaseo || entry !== undefined)
            : strategy === "discovery-refresh"
              ? availableInPaseo || entry !== undefined
              : false;

        const enabled = Boolean(
          preferences &&
          !disabledInPaseo &&
          (syncable || refreshable) &&
          isProviderSyncEnabled(preferences, provider, defaultEnabled),
        );

        const sourceFormat =
          strategy === "file-sync" ? (adapter?.descriptor.id ?? overrideFormatId) : undefined;
        const sourceOrigin: SyncProviderStatus["sourceOrigin"] =
          strategy === "file-sync" ? (resolved ? resolved.origin : "none") : "none";
        const sourceDiagnostic =
          strategy === "file-sync" && resolved?.origin === "unresolved" ? resolved.error : undefined;

        const sourceKey =
          strategy === "file-sync"
            ? JSON.stringify(["file-sync", resolved ? resolved.key : "none"])
            : strategy === "discovery-refresh"
              ? JSON.stringify([
                  "discovery-refresh",
                  watchInfo.origin,
                  watchInfo.paths,
                  watchInfo.diagnostic?.code ?? null,
                ])
              : "inspect-only";

        result.set(provider, {
          enabled,
          sourceKey,
          status: {
            provider,
            ...(label !== undefined ? { label } : {}),
            ...(baseProvider !== undefined ? { baseProvider } : {}),
            builtin,
            availableInPaseo,
            disabledInPaseo,
            ...(order !== undefined ? { order } : {}),
            strategy,
            defaultStrategy,
            strategyOrigin,
            ...(managedProfile ? { managedByCodexDirect: true } : {}),
            ...(sourceFormat !== undefined ? { sourceFormat } : {}),
            sourceFormatOrigin,
            sourceOrigin,
            ...(sourceDiagnostic !== undefined ? { sourceDiagnostic } : {}),
            syncable,
            refreshable,
            staticOverrideMasking,
            staticOverrideModelsCount,
            staticOverrideAdditionalCount,
            refreshIntervalSec,
            refreshIntervalOrigin,
            watchPaths: watchInfo.paths,
            watchPathsOrigin: watchInfo.origin,
            ...(watchInfo.diagnostic !== undefined ? { watchDiagnostic: watchInfo.diagnostic } : {}),
            defaultEnabled,
            enabled,
          },
          paths: async () => {
            if (strategy === "discovery-refresh") return [...watchInfo.paths];
            if (strategy === "file-sync" && resolved && resolved.origin !== "unresolved") {
              return resolved.paths();
            }
            return [];
          },
          read: async () => {
            if (strategy === "inspect-only") return { ok: false, error: diag("provider_inspect_only") };
            if (strategy !== "file-sync") return { ok: false, error: diag("provider_not_file_sync") };
            if (!resolved) return { ok: false, error: diag("source_unbound") };
            if (resolved.origin === "unresolved") return { ok: false, error: resolved.error };
            return resolved.read();
          },
        });
      }

      return result;
    },
  };
}
