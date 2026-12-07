import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import {
  findSnapshotEntry,
  mergeCatalogModels,
  normalizeSnapshotModels,
  parsePaseoModelList,
  type ParsedModelList,
  type PaseoModel,
} from "../shared/model";
import type { SyncProvider } from "../shared/settings";

export type DaemonConfig = Awaited<ReturnType<PluginPaseoApi["config"]["get"]>>["config"];
export type ProviderSnapshot = Awaited<ReturnType<PluginPaseoApi["providers"]["snapshot"]>>;

export type CatalogSourceKind = "configured" | "discovered" | "empty" | "invalid";

export interface ProviderCatalogState {
  provider: SyncProvider;
  configured: ParsedModelList;
  additional: ParsedModelList;
  discovered: PaseoModel[];
  /** Deduplicated effective catalog matching Paseo's merge rules (primary overlaid by additional). */
  effectiveModels: PaseoModel[];
  primaryModels: PaseoModel[];
  additionalModels: PaseoModel[];
  sourceKind: CatalogSourceKind;
  defaultModel: PaseoModel | undefined;
  hasExplicitEmptyModels: boolean;
  hasAdditionalOverlay: boolean;
  providerDisabledInPaseo: boolean;
  paseoFetchedAt?: string;
  rawConfigJson: string;
}

type ProviderConfigLike = {
  readonly enabled?: unknown;
  readonly models?: unknown;
  readonly additionalModels?: unknown;
};

export type DaemonConfigLike = {
  readonly providers?: Readonly<Record<string, ProviderConfigLike | undefined>>;
};

function buildSafeRawConfigJson(providerConfig: ProviderConfigLike | undefined): string {
  const safeView: Record<string, unknown> = {};
  if (providerConfig?.models !== undefined) {
    safeView.models = providerConfig.models;
  }
  if (providerConfig?.additionalModels !== undefined) {
    safeView.additionalModels = providerConfig.additionalModels;
  }
  return JSON.stringify(safeView, null, 2);
}

export function parseProviderCatalog(
  config: DaemonConfig | DaemonConfigLike | undefined,
  snapshot: ProviderSnapshot | undefined,
  provider: SyncProvider,
): ProviderCatalogState {
  const providerConfig = config?.providers?.[provider] as ProviderConfigLike | undefined;
  const configured = parsePaseoModelList(providerConfig?.models, 3);
  const additional = parsePaseoModelList(providerConfig?.additionalModels, 3);
  const discovered = normalizeSnapshotModels(snapshot, provider);
  const snapshotEntry = findSnapshotEntry(snapshot, provider);

  const additionalModels = additional.state === "configured" ? additional.models : [];
  const hasAdditionalOverlay = additionalModels.length > 0;
  const hasExplicitEmptyModels =
    configured.state === "configured" && configured.models.length === 0;

  let sourceKind: CatalogSourceKind;
  let primaryModels: PaseoModel[];

  if (configured.state === "invalid" || additional.state === "invalid") {
    sourceKind = "invalid";
    primaryModels = configured.state === "configured" ? configured.models : [];
  } else if (configured.state === "configured" && configured.models.length > 0) {
    sourceKind = "configured";
    primaryModels = configured.models;
  } else if (discovered.length > 0) {
    sourceKind = "discovered";
    primaryModels = discovered;
  } else {
    sourceKind = "empty";
    primaryModels = [];
  }

  // Merge using the same overlay semantics Paseo and server/diff.ts apply (no double-counting!).
  const effectiveModels =
    sourceKind !== "invalid"
      ? mergeCatalogModels(primaryModels, additionalModels)
      : primaryModels;

  const defaultModel = effectiveModels.find((model) => model.isDefault === true);

  return {
    provider,
    configured,
    additional,
    discovered,
    effectiveModels,
    primaryModels,
    additionalModels,
    sourceKind,
    defaultModel,
    hasExplicitEmptyModels,
    hasAdditionalOverlay,
    providerDisabledInPaseo: providerConfig?.enabled === false,
    ...(snapshotEntry?.fetchedAt ? { paseoFetchedAt: snapshotEntry.fetchedAt } : {}),
    rawConfigJson: buildSafeRawConfigJson(providerConfig),
  };
}

export function parseAllProviderCatalogs(
  config: DaemonConfig | DaemonConfigLike | undefined,
  snapshot: ProviderSnapshot | undefined,
  providers: readonly SyncProvider[],
): Record<SyncProvider, ProviderCatalogState> {
  const catalogs: Record<SyncProvider, ProviderCatalogState> = {};
  for (const provider of providers) {
    catalogs[provider] = parseProviderCatalog(config, snapshot, provider);
  }
  return catalogs;
}

export function filterModels(models: readonly PaseoModel[], query: string): PaseoModel[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...models];
  return models.filter((model) => {
    if (model.label.toLowerCase().includes(needle)) return true;
    if (model.id.toLowerCase().includes(needle)) return true;
    if (model.description?.toLowerCase().includes(needle)) return true;
    if (
      model.thinkingOptions?.some(
        (option) =>
          option.label.toLowerCase().includes(needle) ||
          option.id.toLowerCase().includes(needle),
      )
    ) {
      return true;
    }
    return false;
  });
}

export function summarizeCatalogCounts(
  catalogs: Readonly<Record<string, ProviderCatalogState>>,
  providers: readonly string[] = Object.keys(catalogs),
): { configuredCount: number; effectiveCount: number; overlayCount: number } {
  let configuredCount = 0;
  let effectiveCount = 0;
  let overlayCount = 0;
  for (const provider of providers) {
    const item = catalogs[provider];
    if (!item) continue;
    if (item.configured.state === "configured") {
      configuredCount += item.configured.models.length;
    }
    effectiveCount += item.effectiveModels.length;
    overlayCount += item.additionalModels.length;
  }
  return { configuredCount, effectiveCount, overlayCount };
}
