import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { homedir } from "node:os";
import { join } from "node:path";
import type { StatusOutput } from "../shared/rpc";
import {
  SYNC_PROVIDERS,
  type ModelSyncPreferences,
  type SyncProvider,
} from "../shared/settings";
import type { SyncDependencies } from "./engine";
import { readClaudeSource } from "./sources/claude";
import { antigravitySettingsPath, readAntigravitySource } from "./sources/antigravity";
import { codexSourcePaths, readCodexSource } from "./sources/codex";

export const PLUGIN_VERSION = "0.3.0";

export function paseoHome(): string {
  return process.env.PASEO_HOME || join(homedir(), ".paseo");
}

export function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
}

export async function sourcePaths(provider: SyncProvider): Promise<string[]> {
  switch (provider) {
    case "claude": return [join(claudeConfigDir(), "settings.json")];
    case "codex": return codexSourcePaths(homedir(), process.env.CODEX_HOME);
    case "antigravity": return [antigravitySettingsPath(homedir())];
  }
}

export function readRuntimeSource(provider: SyncProvider) {
  switch (provider) {
    case "claude": return readClaudeSource(claudeConfigDir());
    case "codex": return readCodexSource(homedir(), process.env.CODEX_HOME);
    case "antigravity": return readAntigravitySource(antigravitySettingsPath(homedir()));
  }
}

export function runtimeDependencies(
  paseo: PluginHandlerContext["paseo"],
  preferences: ModelSyncPreferences,
): SyncDependencies {
  return {
    preferences,
    readSource: readRuntimeSource,
    readConfig: async () => (await paseo.config.get()).config,
    patchConfig: async (patch) => (await paseo.config.patch(patch)).config,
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
      target: "models",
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
      target: "models",
    })),
  };
}
