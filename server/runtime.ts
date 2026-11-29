import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ModelSyncPreferences } from "../shared/settings";
import { createOwnershipStore, type OwnershipStore } from "./ownership";
import { readCodexSource } from "./sources/codex";
import type { SyncDependencies } from "./sync";

export function createRuntimeOwnership(): OwnershipStore {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  return createOwnershipStore(join(home, "plugin-data", "model-sync"));
}

export function runtimeDependencies(
  paseo: PluginHandlerContext["paseo"],
  preferences: ModelSyncPreferences,
  ownership: OwnershipStore,
): SyncDependencies {
  return {
    preferences,
    readSource: (provider) => provider === "codex"
      ? readCodexSource(homedir())
      : Promise.resolve({ ok: false, error: "第 4 步实现" }),
    readConfig: async () => (await paseo.config.get()).config,
    patchConfig: async (patch) => (await paseo.config.patch(patch)).config,
    ownership,
  };
}
