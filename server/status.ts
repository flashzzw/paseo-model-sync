import { SYNC_PROVIDERS, type ModelSyncPreferences } from "../shared/settings";

export const PLUGIN_VERSION = "0.1.0";

export interface ModelSyncStatus {
  version: string;
  dryRun: boolean;
  autoSync: boolean;
  providers: { provider: (typeof SYNC_PROVIDERS)[number]; enabled: boolean }[];
}

export function buildStatus(preferences: ModelSyncPreferences): ModelSyncStatus {
  return {
    version: PLUGIN_VERSION,
    dryRun: preferences.dryRun,
    autoSync: preferences.autoSync,
    providers: SYNC_PROVIDERS.map((provider) => ({ provider, enabled: preferences[provider] })),
  };
}
