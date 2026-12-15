import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { PaseoModelSchema, type PaseoModel } from "./model";

export const AUTO_SYNC_MODES = ["off", "preview", "apply"] as const;
export type AutoSyncMode = (typeof AUTO_SYNC_MODES)[number];

export const CATALOG_STRATEGIES = ["file-sync", "discovery-refresh", "inspect-only"] as const;
export type CatalogStrategy = (typeof CATALOG_STRATEGIES)[number];

export const MODEL_SORT_MODES = ["source", "custom", "label-asc"] as const;
export type ModelSortMode = (typeof MODEL_SORT_MODES)[number];

export const DEFAULT_REFRESH_INTERVAL_SEC = 300;
export const MIN_REFRESH_INTERVAL_SEC = 60;
export const MAX_REFRESH_INTERVAL_SEC = 86_400;

export const providerIdSchema = z.string().regex(/^[a-z][a-z0-9-]*$/);
export type SyncProvider = z.output<typeof providerIdSchema>;

export const sourceFormatIdSchema = z.string().regex(/^[a-z][a-z0-9-]*$/);
export type SourceFormatId = z.output<typeof sourceFormatIdSchema>;

export const refreshIntervalSecSchema = z
  .number()
  .int()
  .refine(
    (value) => value === 0 || (value >= MIN_REFRESH_INTERVAL_SEC && value <= MAX_REFRESH_INTERVAL_SEC),
    { message: `Refresh interval must be 0 (off) or between ${MIN_REFRESH_INTERVAL_SEC} and ${MAX_REFRESH_INTERVAL_SEC} seconds.` },
  );

const watchPathSchema = z.string().trim().min(1);
const nonEmptyTrimmedStringSchema = z.string().trim().min(1);

const providerPreferencesSchema = z.object({
  enabled: z.boolean().optional(),
  strategy: z.enum(CATALOG_STRATEGIES).optional(),
  sourceFormat: sourceFormatIdSchema.optional(),
  sourcePath: nonEmptyTrimmedStringSchema.optional(),
  refreshIntervalSec: refreshIntervalSecSchema.optional(),
  watchPaths: z.array(watchPathSchema).optional(),
  modelSortMode: z.enum(MODEL_SORT_MODES).optional(),
  modelOrder: z.array(nonEmptyTrimmedStringSchema).optional(),
  modelThinkingDefaults: z.record(nonEmptyTrimmedStringSchema, nonEmptyTrimmedStringSchema).optional(),
  defaultModeId: nonEmptyTrimmedStringSchema.optional(),
  reviewModelId: nonEmptyTrimmedStringSchema.optional(),
  customModels: z.array(PaseoModelSchema).optional(),
  excludedModels: z.array(PaseoModelSchema).optional(),
});
export type ProviderPreferences = z.output<typeof providerPreferencesSchema>;

const preferencesSchema = z.object({
  autoSyncMode: z.enum(AUTO_SYNC_MODES).default("off"),
  autoRefreshEnabled: z.boolean().default(false),
  defaultRefreshIntervalSec: refreshIntervalSecSchema.default(DEFAULT_REFRESH_INTERVAL_SEC),
  providers: z.record(providerIdSchema, providerPreferencesSchema).default({}),
});

export type ModelSyncPreferences = z.output<typeof preferencesSchema>;

const LEGACY_TOP_LEVEL_PROVIDERS = ["claude", "codex", "antigravity"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeModelEntry(raw: unknown): PaseoModel | undefined {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed ? { id: trimmed, label: trimmed } : undefined;
  }
  const parsed = PaseoModelSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const id = parsed.data.id.trim();
  const label = parsed.data.label.trim() || id;
  if (!id) return undefined;
  const description = parsed.data.description?.trim();
  const thinkingOptions = parsed.data.thinkingOptions
    ?.map((option) => ({
      id: option.id.trim(),
      label: option.label.trim() || option.id.trim(),
      ...(option.description?.trim() ? { description: option.description.trim() } : {}),
      ...(option.isDefault === true ? { isDefault: true } : {}),
    }))
    .filter((option) => option.id.length > 0);
  return {
    id,
    label,
    ...(description ? { description } : {}),
    ...(parsed.data.isDefault !== undefined ? { isDefault: parsed.data.isDefault } : {}),
    ...(thinkingOptions && thinkingOptions.length > 0 ? { thinkingOptions } : {}),
  };
}

function normalizeModelList(raw: unknown, allowStringFallback = false): PaseoModel[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, PaseoModel>();
  for (const item of raw) {
    if (!allowStringFallback && typeof item === "string") continue;
    const normalized = normalizeModelEntry(item);
    if (!normalized) continue;
    byId.set(normalized.id, normalized);
  }
  return [...byId.values()];
}

/**
 * Migrates v1/v2/v3/v4/v5/v6 preferences into v7:
 * - Maps legacy `(autoSync, dryRun)` into `autoSyncMode` (`off` | `preview` | `apply`).
 * - Folds legacy top-level `claude`/`codex`/`antigravity` booleans into `providers.<id>.enabled`
 *   without overwriting an explicit per-provider value.
 * - Preserves explicit v4 `sourceFormat` / `sourcePath` overrides by setting `strategy: "file-sync"`
 *   so users with custom file-sync bindings keep working seamlessly, while unoverridden providers
 *   (including `antigravity` and ACP providers) inherit v5+ automatic strategy resolution.
 * - Initializes `autoRefreshEnabled: false` and `defaultRefreshIntervalSec: 300` when absent.
 * - Deduplicates `modelOrder` and normalizes empty `modelThinkingDefaults` for v6 preferences.
 * - Normalizes & deduplicates per-provider `customModels` and `excludedModels` for v7 preferences,
 *   keeping them mutually exclusive (`customModels` takes precedence).
 */
export function migratePreferences(raw: unknown): ModelSyncPreferences {
  if (!isRecord(raw)) {
    return preferencesSchema.parse(raw);
  }

  let autoSyncMode: unknown = raw.autoSyncMode;
  if (autoSyncMode === undefined) {
    if (raw.autoSync === true) {
      autoSyncMode = raw.dryRun === false ? "apply" : "preview";
    } else {
      autoSyncMode = "off";
    }
  }

  const nextProviders: Record<string, Record<string, unknown>> = {};
  if (isRecord(raw.providers)) {
    for (const [id, entry] of Object.entries(raw.providers)) {
      if (!isRecord(entry)) continue;
      const cloned: Record<string, unknown> = { ...entry };
      if (
        cloned.strategy === undefined &&
        (cloned.sourceFormat !== undefined || cloned.sourcePath !== undefined)
      ) {
        cloned.strategy = "file-sync";
      }
      if (cloned.modelOrder !== undefined) {
        if (Array.isArray(cloned.modelOrder)) {
          const seen = new Set<string>();
          const unique: string[] = [];
          for (const item of cloned.modelOrder) {
            if (typeof item !== "string") continue;
            const trimmed = item.trim();
            if (!trimmed || seen.has(trimmed)) continue;
            seen.add(trimmed);
            unique.push(trimmed);
          }
          if (unique.length > 0) {
            cloned.modelOrder = unique;
          } else {
            delete cloned.modelOrder;
          }
        } else {
          delete cloned.modelOrder;
        }
      }
      if (cloned.modelThinkingDefaults !== undefined) {
        if (isRecord(cloned.modelThinkingDefaults)) {
          const cleaned: Record<string, string> = {};
          for (const [modelId, effort] of Object.entries(cloned.modelThinkingDefaults)) {
            const k = modelId.trim();
            const v = typeof effort === "string" ? effort.trim() : "";
            if (k && v) cleaned[k] = v;
          }
          if (Object.keys(cleaned).length > 0) {
            cloned.modelThinkingDefaults = cleaned;
          } else {
            delete cloned.modelThinkingDefaults;
          }
        } else {
          delete cloned.modelThinkingDefaults;
        }
      }
      if (cloned.defaultModeId !== undefined) {
        const trimmedMode =
          typeof cloned.defaultModeId === "string" ? cloned.defaultModeId.trim() : "";
        if (trimmedMode) {
          cloned.defaultModeId = trimmedMode;
        } else {
          delete cloned.defaultModeId;
        }
      }
      if (cloned.reviewModelId !== undefined) {
        const value = typeof cloned.reviewModelId === "string" ? cloned.reviewModelId.trim() : "";
        if (value) cloned.reviewModelId = value;
        else delete cloned.reviewModelId;
      }
      const customModels = normalizeModelList(cloned.customModels, false);
      if (customModels.length > 0) {
        cloned.customModels = customModels;
      } else {
        delete cloned.customModels;
      }
      const customIds = new Set(customModels.map((model) => model.id));
      const excludedModels = normalizeModelList(cloned.excludedModels, true).filter(
        (model) => !customIds.has(model.id),
      );
      if (excludedModels.length > 0) {
        cloned.excludedModels = excludedModels;
      } else {
        delete cloned.excludedModels;
      }
      nextProviders[id] = cloned;
    }
  }

  for (const legacyId of LEGACY_TOP_LEVEL_PROVIDERS) {
    const legacyEnabled = raw[legacyId];
    if (typeof legacyEnabled !== "boolean") continue;
    const existing = nextProviders[legacyId];
    if (existing?.enabled === undefined) {
      nextProviders[legacyId] = { ...existing, enabled: legacyEnabled };
    }
  }

  const autoRefreshEnabled =
    typeof raw.autoRefreshEnabled === "boolean" ? raw.autoRefreshEnabled : false;
  const defaultRefreshIntervalSec =
    raw.defaultRefreshIntervalSec !== undefined
      ? raw.defaultRefreshIntervalSec
      : DEFAULT_REFRESH_INTERVAL_SEC;

  return preferencesSchema.parse({
    autoSyncMode,
    autoRefreshEnabled,
    defaultRefreshIntervalSec,
    providers: nextProviders,
  });
}

export const modelSyncSettings = defineSettings({
  id: "preferences",
  scope: "host",
  version: 7,
  schema: preferencesSchema,
  migrate: (values) => migratePreferences(values),
});

export function providerPreferences(
  preferences: ModelSyncPreferences,
  provider: SyncProvider,
): ProviderPreferences | undefined {
  const configured = preferences.providers;
  return Object.hasOwn(configured, provider) ? configured[provider] : undefined;
}

export function isProviderSyncEnabled(
  preferences: ModelSyncPreferences,
  provider: SyncProvider,
  defaultEnabled: boolean,
): boolean {
  return providerPreferences(preferences, provider)?.enabled ?? defaultEnabled;
}

export function effectiveRefreshIntervalSec(
  preferences: ModelSyncPreferences,
  provider: SyncProvider,
): number {
  return (
    providerPreferences(preferences, provider)?.refreshIntervalSec ??
    preferences.defaultRefreshIntervalSec
  );
}

function stableRecordEntries(
  record: Readonly<Record<string, string>> | undefined,
): [string, string][] | null {
  if (!record) return null;
  const entries = Object.entries(record).sort(([a], [b]) => a.localeCompare(b));
  return entries.length > 0 ? entries : null;
}

/**
 * Strategy-aware preference fingerprint: toggling `autoRefreshEnabled` never restarts `file-sync`
 * watchers, toggling `autoSyncMode` never restarts `discovery-refresh` watchers or timers, and
 * changing runtime-only session defaults (`defaultModeId`) never restarts any catalog watcher.
 */
export function providerPreferenceKey(
  preferences: ModelSyncPreferences,
  provider: SyncProvider,
  defaultEnabled: boolean,
  strategy: CatalogStrategy = "file-sync",
): string {
  const entry = providerPreferences(preferences, provider);
  const enabled = entry?.enabled ?? defaultEnabled;
  if (strategy === "discovery-refresh") {
    return JSON.stringify([
      "discovery-refresh",
      preferences.autoRefreshEnabled,
      entry?.refreshIntervalSec ?? preferences.defaultRefreshIntervalSec,
      enabled,
      entry?.watchPaths ?? null,
    ]);
  }
  if (strategy === "inspect-only") {
    return JSON.stringify(["inspect-only", enabled]);
  }
  return JSON.stringify([
    "file-sync",
    preferences.autoSyncMode,
    enabled,
    entry?.sourceFormat ?? null,
    entry?.sourcePath ?? null,
    entry?.modelSortMode ?? "source",
    entry?.modelOrder ?? null,
    stableRecordEntries(entry?.modelThinkingDefaults),
    entry?.customModels ?? null,
    entry?.excludedModels?.map((model) => model.id) ?? null,
  ]);
}
