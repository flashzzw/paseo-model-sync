import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const AUTO_SYNC_MODES = ["off", "preview", "apply"] as const;
export type AutoSyncMode = (typeof AUTO_SYNC_MODES)[number];

export const providerIdSchema = z.string().regex(/^[a-z][a-z0-9-]*$/);
export type SyncProvider = z.output<typeof providerIdSchema>;

export const sourceFormatIdSchema = z.string().regex(/^[a-z][a-z0-9-]*$/);
export type SourceFormatId = z.output<typeof sourceFormatIdSchema>;

const providerPreferencesSchema = z.object({
  enabled: z.boolean().optional(),
  sourceFormat: sourceFormatIdSchema.optional(),
  sourcePath: z.string().trim().min(1).optional(),
});
export type ProviderPreferences = z.output<typeof providerPreferencesSchema>;

const preferencesSchema = z.object({
  autoSyncMode: z.enum(AUTO_SYNC_MODES).default("off"),
  providers: z.record(providerIdSchema, providerPreferencesSchema).default({}),
});

export type ModelSyncPreferences = z.output<typeof preferencesSchema>;

const LEGACY_TOP_LEVEL_PROVIDERS = ["claude", "codex", "antigravity"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Migrates v1/v2/v3 preferences into v4:
 * - Maps legacy `(autoSync, dryRun)` into `autoSyncMode` (`off` | `preview` | `apply`).
 * - Folds legacy top-level `claude`/`codex`/`antigravity` booleans into `providers.<id>.enabled`
 *   without overwriting an explicit per-provider value.
 * - Drops obsolete v1 target fields and top-level boolean columns.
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
      if (isRecord(entry)) {
        nextProviders[id] = { ...entry };
      }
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

  return preferencesSchema.parse({
    autoSyncMode,
    providers: nextProviders,
  });
}

export const modelSyncSettings = defineSettings({
  id: "preferences",
  scope: "host",
  version: 4,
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

export function providerPreferenceKey(
  preferences: ModelSyncPreferences,
  provider: SyncProvider,
  defaultEnabled: boolean,
): string {
  const entry = providerPreferences(preferences, provider);
  return JSON.stringify([
    preferences.autoSyncMode,
    entry?.enabled ?? defaultEnabled,
    entry?.sourceFormat ?? null,
    entry?.sourcePath ?? null,
  ]);
}
