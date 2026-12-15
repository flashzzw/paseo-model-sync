import { z } from "zod";
import { extractTransformOptions, transformCatalogModels } from "../shared/catalog-transform";
import type { PaseoModel } from "../shared/model";
import { providerPreferences, type ModelSyncPreferences } from "../shared/settings";
import { withLocalPaseo } from "./connection";
import type { LaunchEntry } from "./sources/types";

export const CODEX_DIRECT = "codex-direct";

export function isCodexDirectProfile(provider: string, entry: LaunchEntry | undefined): boolean {
  return provider === CODEX_DIRECT && entry?.description === "Managed by the Codex Direct plugin" &&
    entry.extends === "codex" && Array.isArray(entry.command) &&
    entry.command[0] === "codex" && entry.command[1] === "-c" && entry.command[2] === `model_provider=${JSON.stringify(CODEX_DIRECT)}`;
}

export function resolveCodexDirectCatalog(models: PaseoModel[], preferences: ModelSyncPreferences): PaseoModel[] {
  return transformCatalogModels(models, extractTransformOptions(providerPreferences(preferences, CODEX_DIRECT))).models;
}

const applyResult = z.object({ changed: z.boolean() });

export function applyCodexDirectCatalog(home: string): Promise<boolean> {
  return withLocalPaseo(home, async (_paseo, client) => {
    const output = await client.invokePluginRpc(CODEX_DIRECT, "codex-direct.apply-model-sync-catalog-v1", {});
    return applyResult.parse(output).changed;
  });
}
