import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** The providers this plugin knows how to read from local config. */
export const SYNC_PROVIDERS = ["claude", "codex"] as const;
export type SyncProvider = (typeof SYNC_PROVIDERS)[number];

/**
 * Which Paseo provider field receives synced models.
 * - `additionalModels` merges by id on top of Paseo's own catalog (built-in plus discovered).
 * - `models` replaces that catalog entirely, so it must hold the full list.
 */
export const SYNC_TARGETS = ["additionalModels", "models"] as const;
export type SyncTarget = (typeof SYNC_TARGETS)[number];

export const DEFAULT_TARGETS: Readonly<Record<SyncProvider, SyncTarget>> = {
  claude: "additionalModels",
  codex: "models",
};

/**
 * Host-scoped: the source files live on the daemon's machine, so one choice per host.
 * `dryRun` defaults on; a sync reports configuration changes until explicitly enabled to write.
 * Claude defaults to `additionalModels` because Paseo already discovers the settings.json models;
 * Codex defaults to `models` because its cache is the complete list.
 */
export const modelSyncSettings = defineSettings({
  id: "preferences",
  scope: "host",
  version: 1,
  schema: z.object({
    claude: z.boolean().default(true),
    codex: z.boolean().default(true),
    claudeTarget: z.enum(SYNC_TARGETS).default(DEFAULT_TARGETS.claude),
    codexTarget: z.enum(SYNC_TARGETS).default(DEFAULT_TARGETS.codex),
    dryRun: z.boolean().default(true),
    autoSync: z.boolean().default(false),
  }),
});

export type ModelSyncPreferences = z.output<typeof modelSyncSettings.schema>;

export function enabledProviders(preferences: ModelSyncPreferences): SyncProvider[] {
  return SYNC_PROVIDERS.filter((provider) => preferences[provider]);
}

export function targetFor(preferences: ModelSyncPreferences, provider: SyncProvider): SyncTarget {
  return provider === "claude" ? preferences.claudeTarget : preferences.codexTarget;
}

/** Stable signature for all settings that affect automatic sync behavior for a provider. */
export function providerPreferenceKey(preferences: ModelSyncPreferences, provider: SyncProvider): string {
  return JSON.stringify([
    preferences.autoSync,
    preferences[provider],
    preferences.dryRun,
    targetFor(preferences, provider),
  ]);
}
