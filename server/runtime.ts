import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ModelSyncPreferences, SyncProvider } from "../shared/settings";
import { createOwnershipStore, type OwnershipStore } from "./ownership";
import { readClaudeSource } from "./sources/claude";
import { readCodexSource } from "./sources/codex";
import type { SyncDependencies } from "./sync";

export function paseoHome(): string {
  return process.env.PASEO_HOME || join(homedir(), ".paseo");
}

export function createRuntimeOwnership(): OwnershipStore {
  return createOwnershipStore(join(paseoHome(), "plugin-data", "model-sync"));
}

export function sourcePaths(provider: SyncProvider): string[] {
  return provider === "claude"
    ? [join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "settings.json")]
    : [join(homedir(), ".codex", "models_cache.json"), join(homedir(), ".codex", "config.toml")];
}

export function readRuntimeSource(provider: SyncProvider) {
  return provider === "codex" ? readCodexSource(homedir())
    : readClaudeSource(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"));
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
