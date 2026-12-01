import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const SYNC_PROVIDERS = ["claude", "codex", "antigravity"] as const;
export type SyncProvider = (typeof SYNC_PROVIDERS)[number];

const preferences = z.object({
  claude: z.boolean().default(true),
  codex: z.boolean().default(true),
  antigravity: z.boolean().default(true),
  dryRun: z.boolean().default(true),
  autoSync: z.boolean().default(false),
});

export const modelSyncSettings = defineSettings({
  id: "preferences",
  scope: "host",
  version: 2,
  schema: preferences,
  // Version 1 stored per-provider targets. Preserve toggles and discard the obsolete targets.
  migrate: (values) => preferences.parse(values),
});

export type ModelSyncPreferences = z.output<typeof preferences>;

export function enabledProviders(preferences: ModelSyncPreferences): SyncProvider[] {
  return SYNC_PROVIDERS.filter(provider => preferences[provider]);
}

export function providerPreferenceKey(preferences: ModelSyncPreferences, provider: SyncProvider): string {
  return JSON.stringify([preferences.autoSync, preferences[provider], preferences.dryRun]);
}
