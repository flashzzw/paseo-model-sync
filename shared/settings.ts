import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const AUTO_SYNC_MODES = ["off", "preview", "apply"] as const;
export type AutoSyncMode = (typeof AUTO_SYNC_MODES)[number];

export const CATALOG_STRATEGIES = ["file-sync", "discovery-refresh", "inspect-only"] as const;
export type CatalogStrategy = (typeof CATALOG_STRATEGIES)[number];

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

const providerPreferencesSchema = z.object({
  enabled: z.boolean().optional(),
  strategy: z.enum(CATALOG_STRATEGIES).optional(),
  sourceFormat: sourceFormatIdSchema.optional(),
  sourcePath: z.string().trim().min(1).optional(),
  refreshIntervalSec: refreshIntervalSecSchema.optional(),
  watchPaths: z.array(watchPathSchema).optional(),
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

/**
 * Migrates v1/v2/v3/v4 preferences into v5:
 * - Maps legacy `(autoSync, dryRun)` into `autoSyncMode` (`off` | `preview` | `apply`).
 * - Folds legacy top-level `claude`/`codex`/`antigravity` booleans into `providers.<id>.enabled`
 *   without overwriting an explicit per-provider value.
 * - Preserves explicit v4 `sourceFormat` / `sourcePath` overrides by setting `strategy: "file-sync"`
 *   so users with custom file-sync bindings keep working seamlessly, while unoverridden providers
 *   (including `antigravity` and ACP providers) inherit v5 automatic strategy resolution.
 * - Initializes `autoRefreshEnabled: false` and `defaultRefreshIntervalSec: 300` when absent.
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
  version: 5,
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

/**
 * Strategy-aware preference fingerprint: toggling `autoRefreshEnabled` never restarts `file-sync`
 * watchers, and toggling `autoSyncMode` never restarts `discovery-refresh` watchers or timers.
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
  ]);
}
