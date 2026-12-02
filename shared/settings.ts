import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const SYNC_PROVIDERS = ["claude", "codex", "antigravity"] as const;
export type SourceProvider = (typeof SYNC_PROVIDERS)[number];
export const providerIdSchema = z.string().regex(/^[a-z][a-z0-9-]*$/);
export type SyncProvider = z.output<typeof providerIdSchema>;

const providerPreferencesSchema = z.object({
  enabled: z.boolean().optional(),
  sourcePath: z.string().trim().min(1).optional(),
});
export type ProviderPreferences = z.output<typeof providerPreferencesSchema>;

const preferences = z.object({
  claude: z.boolean().default(true),
  codex: z.boolean().default(true),
  antigravity: z.boolean().default(true),
  dryRun: z.boolean().default(true),
  autoSync: z.boolean().default(false),
  providers: z.record(providerIdSchema, providerPreferencesSchema).optional(),
});

export const modelSyncSettings = defineSettings({
  id: "preferences",
  scope: "host",
  version: 3,
  schema: preferences,
  // Version 1 stored per-provider targets. Preserve toggles and discard the obsolete targets.
  migrate: (values) => preferences.parse(values),
});

export type ModelSyncPreferences = z.output<typeof preferences>;

export function providerPreferences(preferences: ModelSyncPreferences, provider: SyncProvider): ProviderPreferences | undefined {
  const configured = preferences.providers;
  return configured && Object.hasOwn(configured, provider) ? configured[provider] : undefined;
}

export function syncEnabled(preferences: ModelSyncPreferences, provider: SyncProvider, kind: SourceProvider): boolean {
  return providerPreferences(preferences, provider)?.enabled ?? (provider === kind ? preferences[kind] : true);
}

export function providerPreferenceKey(preferences: ModelSyncPreferences, provider: SyncProvider, kind: SourceProvider): string {
  return JSON.stringify([
    preferences.autoSync,
    preferences.dryRun,
    syncEnabled(preferences, provider, kind),
    providerPreferences(preferences, provider)?.sourcePath,
  ]);
}
