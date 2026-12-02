import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import { z } from "zod";
import { PaseoModelSchema, type PaseoModel, type PaseoThinkingOption } from "../shared/model";
import { SYNC_PROVIDERS, type SyncProvider } from "../shared/settings";

export type DaemonConfig = Awaited<ReturnType<PluginPaseoApi["config"]["get"]>>["config"];
export type ProviderSnapshot = Awaited<ReturnType<PluginPaseoApi["providers"]["snapshot"]>>;

export type ParsedModelList =
  | { state: "unset" }
  | { state: "configured"; models: PaseoModel[] }
  | { state: "invalid"; error: string };

export type CatalogSourceKind = "configured" | "discovered" | "empty" | "invalid";

export interface ProviderCatalogState {
  provider: SyncProvider;
  configured: ParsedModelList;
  additional: ParsedModelList;
  discovered: PaseoModel[];
  primaryModels: PaseoModel[];
  additionalModels: PaseoModel[];
  sourceKind: CatalogSourceKind;
  defaultModel: PaseoModel | undefined;
  hasExplicitEmptyModels: boolean;
  hasAdditionalOverlay: boolean;
  providerDisabledInPaseo: boolean;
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

function formatZodIssues(issues: readonly z.core.$ZodIssue[]): string {
  return issues
    .slice(0, 3)
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "<root>";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
}

function parseModelList(raw: unknown): ParsedModelList {
  if (raw === undefined) return { state: "unset" };
  const parsed = z.array(PaseoModelSchema).safeParse(raw);
  if (parsed.success) {
    return { state: "configured", models: parsed.data };
  }
  return { state: "invalid", error: formatZodIssues(parsed.error.issues) };
}

function normalizeSnapshotModels(
  snapshot: ProviderSnapshot | undefined,
  provider: SyncProvider,
): PaseoModel[] {
  const entry = snapshot?.entries?.find((item) => item.provider === provider);
  if (!entry?.models || entry.models.length === 0) return [];

  const result: PaseoModel[] = [];
  for (const raw of entry.models) {
    if (!raw.id || !raw.label) continue;
    let thinkingOptions: PaseoThinkingOption[] | undefined;
    if (raw.thinkingOptions && raw.thinkingOptions.length > 0) {
      thinkingOptions = raw.thinkingOptions.map((option) => ({
        id: option.id,
        label: option.label,
        ...(option.description !== undefined ? { description: option.description } : {}),
        ...(option.isDefault !== undefined
          ? { isDefault: option.isDefault }
          : raw.defaultThinkingOptionId === option.id
            ? { isDefault: true }
            : {}),
      }));
    }
    result.push({
      id: raw.id,
      label: raw.label,
      ...(raw.description !== undefined ? { description: raw.description } : {}),
      ...(raw.isDefault !== undefined ? { isDefault: raw.isDefault } : {}),
      ...(thinkingOptions ? { thinkingOptions } : {}),
    });
  }
  return result;
}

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
  const configured = parseModelList(providerConfig?.models);
  const additional = parseModelList(providerConfig?.additionalModels);
  const discovered = normalizeSnapshotModels(snapshot, provider);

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

  const defaultModel =
    primaryModels.find((model) => model.isDefault === true) ??
    additionalModels.find((model) => model.isDefault === true);

  return {
    provider,
    configured,
    additional,
    discovered,
    primaryModels,
    additionalModels,
    sourceKind,
    defaultModel,
    hasExplicitEmptyModels,
    hasAdditionalOverlay,
    providerDisabledInPaseo: providerConfig?.enabled === false,
    rawConfigJson: buildSafeRawConfigJson(providerConfig),
  };
}

export function parseAllProviderCatalogs(
  config: DaemonConfig | DaemonConfigLike | undefined,
  snapshot: ProviderSnapshot | undefined,
  providers: readonly SyncProvider[] = SYNC_PROVIDERS,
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
    effectiveCount += item.primaryModels.length + item.additionalModels.length;
    overlayCount += item.additionalModels.length;
  }
  return { configuredCount, effectiveCount, overlayCount };
}
