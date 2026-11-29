import type { RpcOutput } from "@getpaseo/plugin";
import type { statusRpc } from "../shared/rpc";
import { SYNC_PROVIDERS, targetFor, type ModelSyncPreferences } from "../shared/settings";

export const PLUGIN_VERSION = "0.2.0";

export type ModelSyncStatus = RpcOutput<typeof statusRpc>;

export function buildStatus(preferences: ModelSyncPreferences): ModelSyncStatus {
  return {
    version: PLUGIN_VERSION,
    dryRun: preferences.dryRun,
    autoSync: preferences.autoSync,
    providers: SYNC_PROVIDERS.map((provider) => ({
      provider,
      enabled: preferences[provider],
      target: targetFor(preferences, provider),
    })),
  };
}
