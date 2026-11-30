import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { homedir } from "node:os";
import { join } from "node:path";
import type { StatusOutput } from "../shared/rpc";
import {
  DEFAULT_TARGETS,
  SYNC_PROVIDERS,
  targetFor,
  type ModelSyncPreferences,
  type SyncProvider,
} from "../shared/settings";
import type { SyncDependencies } from "./engine";
import { createOwnershipStore, type OwnershipStore } from "./ownership";
import { readClaudeSource } from "./sources/claude";
import { readCodexSource } from "./sources/codex";

export const PLUGIN_VERSION = "0.2.0";

export function paseoHome(): string {
  return process.env.PASEO_HOME || join(homedir(), ".paseo");
}

export function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
}

export function createRuntimeOwnership(): OwnershipStore {
  return createOwnershipStore(join(paseoHome(), "plugin-data", "model-sync"));
}

export function sourcePaths(provider: SyncProvider): string[] {
  return provider === "claude"
    ? [join(claudeConfigDir(), "settings.json")]
    : [join(homedir(), ".codex", "models_cache.json"), join(homedir(), ".codex", "config.toml")];
}

export function readRuntimeSource(provider: SyncProvider) {
  return provider === "codex" ? readCodexSource(homedir()) : readClaudeSource(claudeConfigDir());
}

export function runtimeDependencies(
  paseo: PluginHandlerContext["paseo"],
  preferences: ModelSyncPreferences,
  ownership: OwnershipStore,
): SyncDependencies {
  return {
    preferences,
    readSource: readRuntimeSource,
    readConfig: async () => (await paseo.config.get()).config,
    patchConfig: async (patch) => (await paseo.config.patch(patch)).config,
    ownership,
  };
}

export function buildStatus(preferences: ModelSyncPreferences): StatusOutput {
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

export function buildInvalidStatus(settingsError: string): StatusOutput {
  return {
    version: PLUGIN_VERSION,
    dryRun: true,
    autoSync: false,
    settingsError,
    providers: SYNC_PROVIDERS.map((provider) => ({
      provider,
      enabled: false,
      target: DEFAULT_TARGETS[provider],
    })),
  };
}
