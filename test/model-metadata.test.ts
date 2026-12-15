import { describe, expect, it } from "vitest";
import { createModelsDevService } from "../server/models-dev";
import { diffModels, sameModels } from "../server/diff";
import {
  deduplicateCatalogModels,
  evaluateManualCatalogDrift,
  transformCatalogModels,
} from "../shared/catalog-transform";
import { PaseoModelSchema, parsePaseoModelList, restoreModelMetadata } from "../shared/model";
import { buildSuggestedPaseoModel } from "../shared/models-dev";
import { modelSyncSettings } from "../shared/settings";
import { resolveCodexDirectCatalog } from "../server/codex-direct";

const metadata = {
  contextLimit: 200_000,
  inputLimit: 160_000,
  outputLimit: 40_000,
  modalitiesInput: ["text", "image"],
  modalitiesOutput: ["text"],
  toolCall: true,
  attachment: true,
  costInput: 2.5,
  costOutput: 0,
};
const model = { id: "test-model", label: "Test model", metadata };

describe("model capability metadata", () => {
  it("survives validation, saved rules, and the Direct resolver", () => {
    expect(PaseoModelSchema.parse(model)).toEqual(model);
    expect(parsePaseoModelList([model])).toEqual({ state: "configured", models: [model] });
    const preferences = modelSyncSettings.schema.parse({
      providers: { "codex-direct": { customModels: [model] } },
    });
    expect(resolveCodexDirectCatalog([], preferences)).toEqual([model]);
  });

  it("rejects invalid model limits and prices at the public model boundary", () => {
    for (const invalid of [
      { contextLimit: 0 },
      { inputLimit: -1 },
      { outputLimit: 1.5 },
      { costInput: -1 },
      { modalitiesInput: [1] },
    ]) {
      expect(PaseoModelSchema.safeParse({ ...model, metadata: invalid }).success).toBe(false);
    }
  });

  it("carries only declared metadata from models.dev into the suggested model", () => {
    expect(buildSuggestedPaseoModel({ id: "test-model", name: "Test model", ...metadata }))
      .toEqual(model);
    expect(buildSuggestedPaseoModel({ id: "unknown" })).toEqual({ id: "unknown", label: "unknown" });
    expect(buildSuggestedPaseoModel({ id: "known", toolCall: false, attachment: false, costInput: 0 }).metadata)
      .toEqual({ toolCall: false, attachment: false, costInput: 0 });
  });

  it("keeps capability metadata in live models.dev search results", async () => {
    const service = createModelsDevService({
      fetchFn: async () => Response.json({
        openai: {
          name: "OpenAI",
          models: {
            "test-model": {
              name: "Test model",
              limit: { context: 200_000, input: 160_000, output: 40_000 },
              modalities: { input: ["text", "image"], output: ["text"] },
              cost: { input: 2.5, output: 0 },
              tool_call: true,
              attachment: true,
            },
          },
        },
      }),
    });
    const result = await service.search({ query: "test-model" });
    expect(result.ok && result.items[0]?.suggestedModel).toEqual(model);
  });

  it("retains manual metadata through transforms and fills missing duplicate metadata", () => {
    expect(transformCatalogModels([{ id: "test-model", label: "Remote" }], {
      customModels: [model],
      modelThinkingDefaults: { "test-model": "high" },
    }).models).toEqual([model]);
    const result = deduplicateCatalogModels([
      { ...model, metadata: { contextLimit: 100_000 } },
      model,
    ]);
    expect(result.models[0]?.metadata).toEqual({ ...metadata, contextLimit: 100_000 });
  });

  it("reports capability changes without treating Paseo's metadata-free picker as drift", () => {
    const changed = { ...model, metadata: { ...metadata, contextLimit: 100_000 } };
    expect(diffModels([model], [changed]).models[0]?.fields).toEqual(["metadata"]);
    expect(sameModels([model], [changed])).toBe(false);
    expect(evaluateManualCatalogDrift([{ id: model.id, label: model.label }], [model], []).outdatedCustomIds)
      .toEqual([]);
    expect(evaluateManualCatalogDrift([model], [model], []).hasDrift).toBe(false);
    expect(sameModels([model], [{ ...model, metadata: { ...metadata, contextLimit: metadata.contextLimit } }]))
      .toBe(true);
  });

  it("restores saved capabilities when reopening a live picker model for editing", () => {
    expect(restoreModelMetadata({ id: model.id, label: "Edited label" }, [model]))
      .toEqual({ ...model, label: "Edited label" });
    expect(restoreModelMetadata({ id: "unrelated", label: "Unrelated" }, [model]))
      .toEqual({ id: "unrelated", label: "Unrelated" });
  });

  it("returns detached metadata in diff results", () => {
    const result = diffModels([], [model]);
    result.next[0]!.metadata!.modalitiesInput!.push("audio");
    expect(model.metadata.modalitiesInput).toEqual(["text", "image"]);
  });
});
