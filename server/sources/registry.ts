import { homedir } from "node:os";
import { diag } from "../../shared/diagnostics";
import type { SourceFormatDescriptor, SyncProviderStatus } from "../../shared/rpc";
import {
  isProviderSyncEnabled,
  providerIdSchema,
  providerPreferences,
  type ModelSyncPreferences,
  type SourceFormatId,
  type SyncProvider,
} from "../../shared/settings";
import { antigravityMagpieSourceAdapter } from "./antigravity";
import { claudeSourceAdapter } from "./claude";
import { codexSourceAdapter } from "./codex";
import type { ModelSourceResult } from "./io";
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

/**
 * Deep Source Registry module: owns all Source Format adapters, 3-tier Provider Binding
 * resolution (explicit sourceFormat > built-in/extends > provider-ID compatibility > catalog-only),
 * deterministic provider ordering, and fail-closed source resolution.
 */
export function createSourceRegistry(
  adapters: readonly SourceFormatAdapter[] = DEFAULT_SOURCE_ADAPTERS,
): SourceRegistry {
  const byId = new Map<SourceFormatId, SourceFormatAdapter>();
  const byBaseProvider = new Map<string, SourceFormatAdapter>();
  const byProviderId = new Map<string, SourceFormatAdapter>();

  for (const adapter of adapters) {
    byId.set(adapter.descriptor.id, adapter);
    for (const base of adapter.autoBindBaseProviders ?? []) {
      byBaseProvider.set(base, adapter);
    }
    for (const pid of adapter.autoBindProviderIds ?? []) {
      byProviderId.set(pid, adapter);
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

        // 3-tier binding: explicit sourceFormat > built-in/extends > compatibility ID > catalog-only.
        let adapter: SourceFormatAdapter | undefined;
        let sourceFormatOrigin: SyncProviderStatus["sourceFormatOrigin"] = "none";
        let resolved: ResolvedSource | undefined;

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
          adapter = (baseProvider ? byBaseProvider.get(baseProvider) : undefined) ?? byProviderId.get(provider);
          if (adapter) {
            sourceFormatOrigin = "auto";
          }
        }

        if (adapter) {
          resolved = adapter.locate({ home, platform, env, chain, overridePath });
        }

        const syncable = sourceFormatOrigin !== "none";
        const defaultEnabled = syncable && (availableInPaseo || entry !== undefined);
        const enabled = Boolean(
          preferences &&
          syncable &&
          !disabledInPaseo &&
          isProviderSyncEnabled(preferences, provider, defaultEnabled),
        );

        const sourceFormat = adapter?.descriptor.id ?? overrideFormatId;
        const sourceOrigin: SyncProviderStatus["sourceOrigin"] = resolved ? resolved.origin : "none";
        const sourceDiagnostic = resolved?.origin === "unresolved" ? resolved.error : undefined;

        result.set(provider, {
          enabled,
          sourceKey: resolved ? resolved.key : "none",
          status: {
            provider,
            ...(label !== undefined ? { label } : {}),
            ...(baseProvider !== undefined ? { baseProvider } : {}),
            builtin,
            availableInPaseo,
            disabledInPaseo,
            ...(order !== undefined ? { order } : {}),
            ...(sourceFormat !== undefined ? { sourceFormat } : {}),
            sourceFormatOrigin,
            sourceOrigin,
            ...(sourceDiagnostic !== undefined ? { sourceDiagnostic } : {}),
            syncable,
            defaultEnabled,
            enabled,
          },
          paths: async () => (resolved && resolved.origin !== "unresolved" ? resolved.paths() : []),
          read: async () => {
            if (!resolved) return { ok: false, error: diag("provider_catalog_only") };
            if (resolved.origin === "unresolved") return { ok: false, error: resolved.error };
            return resolved.read();
          },
        });
      }

      return result;
    },
  };
}
