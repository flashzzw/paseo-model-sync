import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** The providers this plugin knows how to read from local config. */
export const SYNC_PROVIDERS = ["claude", "codex"] as const;
export type SyncProvider = (typeof SYNC_PROVIDERS)[number];

/**
 * Host-scoped: the source files live on the daemon's machine, so one choice per host.
 * `dryRun` defaults on until writing is proven safe (step 3); a sync then only reports a diff.
 */
export const modelSyncSettings = defineSettings({
  id: "preferences",
  scope: "host",
  version: 1,
  schema: z.object({
    claude: z.boolean().default(true),
    codex: z.boolean().default(true),
    dryRun: z.boolean().default(true),
    autoSync: z.boolean().default(false),
  }),
});

export type ModelSyncPreferences = z.output<typeof modelSyncSettings.schema>;

export function enabledProviders(preferences: ModelSyncPreferences): SyncProvider[] {
  return SYNC_PROVIDERS.filter((provider) => preferences[provider]);
}
