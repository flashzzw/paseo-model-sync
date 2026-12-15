import { z } from "zod";
import { extractTransformOptions, transformCatalogModels } from "../shared/catalog-transform";
import type { PaseoModel } from "../shared/model";
import { providerPreferences, type ModelSyncPreferences } from "../shared/settings";
import { withLocalPaseo } from "./connection";
import type { LaunchEntry } from "./sources/types";

export const CODEX_DIRECT = "codex-direct";

export function isCodexDirectProfile(provider: string, entry: LaunchEntry | undefined): boolean {
  return provider === CODEX_DIRECT && entry?.description === "Managed by the Codex Direct plugin" &&
    entry.extends === "codex";
}

export function resolveCodexDirectCatalog(models: PaseoModel[], preferences: ModelSyncPreferences): PaseoModel[] {
  return transformCatalogModels(models, extractTransformOptions(providerPreferences(preferences, CODEX_DIRECT))).models;
}

export function resolveCodexDirectCatalogSettings(models: PaseoModel[], preferences: ModelSyncPreferences) {
  const effective = resolveCodexDirectCatalog(models, preferences);
  const reviewModelId = providerPreferences(preferences, CODEX_DIRECT)?.reviewModelId;
  if (reviewModelId && !effective.some((model) => model.id === reviewModelId)) {
    throw new Error(`Codex Direct review model is not in the effective catalog: ${reviewModelId}`);
  }
  return { models: effective, ...(reviewModelId ? { reviewModelId } : {}) };
}

const applyResult = z.object({ changed: z.boolean() });
const refreshResult = z.object({
  available: z.boolean(),
  error: z.string().nullable(),
  models: z.array(z.object({ id: z.string(), label: z.string() })),
});
export type CodexDirectRefreshResult = z.output<typeof refreshResult>;

/** Direct owns credentials and backoff; this connection only requests a manual probe. */
export function refreshCodexDirectCatalog(home: string): Promise<CodexDirectRefreshResult> {
  return withLocalPaseo(home, async (_paseo, client) => {
    const output = await client.invokePluginRpc(CODEX_DIRECT, "codex-direct.catalog-refresh-v1", {});
    return refreshResult.parse(output);
  });
}

export function applyCodexDirectCatalog(home: string): Promise<boolean> {
  return withLocalPaseo(home, async (_paseo, client) => {
    const output = await client.invokePluginRpc(CODEX_DIRECT, "codex-direct.apply-model-sync-catalog-v1", {});
    return applyResult.parse(output).changed;
  });
}
