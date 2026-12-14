import { describe, expect, it } from "vitest";
import {
  applyManualCatalogEdits,
  applyThinkingDefaults,
  deduplicateCatalogModels,
  evaluateManualCatalogDrift,
  extractTransformOptions,
  sortCatalogModels,
  transformCatalogModels,
} from "../shared/catalog-transform";
import type { PaseoModel } from "../shared/model";

const sampleModels: PaseoModel[] = [
  {
    id: "zeta-model",
    label: "Zeta",
    thinkingOptions: [
      { id: "low", label: "Low" },
      { id: "medium", label: "Medium", isDefault: true },
      { id: "high", label: "High" },
    ],
  },
  {
    id: "alpha-model",
    label: "Alpha",
    isDefault: true,
    thinkingOptions: [
      { id: "low", label: "Low" },
      { id: "high", label: "High", isDefault: true },
    ],
  },
  {
    id: "beta-model",
    label: "Beta",
  },
];

describe("deduplicateCatalogModels", () => {
  it("preserves order and reports zero dedupedCount when all IDs are unique", () => {
    const result = deduplicateCatalogModels(sampleModels);
    expect(result.dedupedCount).toBe(0);
    expect(result.models).toEqual(sampleModels);
  });

  it("merges duplicate IDs keeping first occurrence metadata while preserving isDefault from later duplicates", () => {
    const input: PaseoModel[] = [
      { id: "m1", label: "First M1", description: "Primary" },
      { id: "m2", label: "M2" },
      { id: "m1", label: "Duplicate M1", isDefault: true },
      { id: "m1", label: "Third M1" },
    ];
    const result = deduplicateCatalogModels(input);
    expect(result.dedupedCount).toBe(2);
    expect(result.models).toEqual([
      { id: "m1", label: "First M1", description: "Primary", isDefault: true },
      { id: "m2", label: "M2" },
    ]);
  });
});

describe("sortCatalogModels", () => {
  it("preserves original order in source mode", () => {
    expect(sortCatalogModels(sampleModels, "source").map((m) => m.id)).toEqual([
      "zeta-model",
      "alpha-model",
      "beta-model",
    ]);
  });

  it("sorts alphabetically by label (tie-breaking by id) in label-asc mode", () => {
    const withTie: PaseoModel[] = [
      { id: "b-id", label: "Same" },
      { id: "a-id", label: "Same" },
      { id: "alpha", label: "Alpha" },
    ];
    expect(sortCatalogModels(withTie, "label-asc").map((m) => m.id)).toEqual([
      "alpha",
      "a-id",
      "b-id",
    ]);
  });

  it("places pinned IDs first in custom mode, ignores stale IDs, and appends new models in source order", () => {
    const sorted = sortCatalogModels(sampleModels, "custom", [
      "beta-model",
      "non-existent-model",
      "zeta-model",
    ]);
    expect(sorted.map((m) => m.id)).toEqual(["beta-model", "zeta-model", "alpha-model"]);
  });

  it("keeps source order when custom order array is empty or undefined", () => {
    expect(sortCatalogModels(sampleModels, "custom", []).map((m) => m.id)).toEqual([
      "zeta-model",
      "alpha-model",
      "beta-model",
    ]);
  });
});

describe("applyThinkingDefaults", () => {
  it("overrides thinkingOptions[].isDefault for matching model and effort without mutating inputs", () => {
    const originalCopy = structuredClone(sampleModels);
    const updated = applyThinkingDefaults(sampleModels, {
      "zeta-model": "high",
      "alpha-model": "low",
    });

    expect(sampleModels).toEqual(originalCopy);
    expect(updated[0]?.thinkingOptions).toEqual([
      { id: "low", label: "Low" },
      { id: "medium", label: "Medium" },
      { id: "high", label: "High", isDefault: true },
    ]);
    expect(updated[1]?.thinkingOptions).toEqual([
      { id: "low", label: "Low", isDefault: true },
      { id: "high", label: "High" },
    ]);
    expect(updated[2]).toEqual(sampleModels[2]);
  });

  it("silently ignores invalid effort IDs or models without thinkingOptions", () => {
    const updated = applyThinkingDefaults(sampleModels, {
      "zeta-model": "nonexistent-effort",
      "beta-model": "high",
      "missing-model": "low",
    });
    expect(updated).toEqual(sampleModels);
  });
});

describe("transformCatalogModels", () => {
  it("applies dedup -> sort -> thinking defaults in sequence", () => {
    const input: PaseoModel[] = [
      ...sampleModels,
      { id: "zeta-model", label: "Duplicate Zeta" },
    ];
    const options = extractTransformOptions({
      modelSortMode: "custom",
      modelOrder: ["alpha-model", "zeta-model"],
      modelThinkingDefaults: { "zeta-model": "low" },
    });
    const result = transformCatalogModels(input, options);
    expect(result.dedupedCount).toBe(1);
    expect(result.models.map((m) => m.id)).toEqual(["alpha-model", "zeta-model", "beta-model"]);
    expect(result.models[1]?.thinkingOptions).toEqual([
      { id: "low", label: "Low", isDefault: true },
      { id: "medium", label: "Medium" },
      { id: "high", label: "High" },
    ]);
  });

  it("applies manual customModels and excludedModels inside transformCatalogModels", () => {
    const astra: PaseoModel = {
      id: "gpt-6.3-astra",
      label: "GPT-6.3 Astra",
      isDefault: true,
      thinkingOptions: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium", isDefault: true },
        { id: "high", label: "High" },
      ],
    };
    const edited = applyManualCatalogEdits(sampleModels, [astra], ["beta-model"]);
    expect(edited.map((m) => m.id)).toEqual(["zeta-model", "alpha-model", "gpt-6.3-astra"]);
    // Previous default is cleared when custom model claims isDefault.
    expect(edited.find((m) => m.id === "alpha-model")?.isDefault).toBeUndefined();
    expect(edited.find((m) => m.id === "gpt-6.3-astra")?.isDefault).toBe(true);

    // Custom model with matching ID overrides existing entry in-place even if also listed in excluded.
    const overrideAlpha: PaseoModel = { id: "alpha-model", label: "Alpha Custom" };
    const overridden = applyManualCatalogEdits(sampleModels, [overrideAlpha], ["alpha-model"]);
    expect(overridden[1]).toEqual({ id: "alpha-model", label: "Alpha Custom" });

    // Full transform pipeline: manual edits -> dedup -> sort -> thinking defaults.
    const options = extractTransformOptions({
      customModels: [astra],
      excludedModels: [{ id: "beta-model", label: "Beta" }],
      modelSortMode: "label-asc",
      modelThinkingDefaults: { "gpt-6.3-astra": "high" },
    });
    const transformed = transformCatalogModels(sampleModels, options);
    expect(transformed.models.map((m) => m.id)).toEqual([
      "alpha-model",
      "gpt-6.3-astra",
      "zeta-model",
    ]);
    expect(
      transformed.models
        .find((m) => m.id === "gpt-6.3-astra")
        ?.thinkingOptions?.find((o) => o.isDefault)?.id,
    ).toBe("high");
  });

  it("detects manual catalog drift for missing custom models, outdated custom models, and present excluded models", () => {
    const astra: PaseoModel = {
      id: "gpt-6.3-astra",
      label: "GPT-6.3 Astra",
      thinkingOptions: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium", isDefault: true },
      ],
    };
    const hiddenBeta: PaseoModel = { id: "beta-model", label: "Beta" };

    // Clean state: custom present and matching, excluded absent.
    const clean = evaluateManualCatalogDrift(
      [sampleModels[0]!, astra],
      [astra],
      [hiddenBeta],
      undefined,
    );
    expect(clean.hasDrift).toBe(false);

    // Drifted state: upstream plugin overwrote catalog (astra missing, beta resurrected).
    const drifted = evaluateManualCatalogDrift(
      sampleModels,
      [astra],
      [hiddenBeta],
      undefined,
    );
    expect(drifted).toEqual({
      hasDrift: true,
      missingCustomIds: ["gpt-6.3-astra"],
      outdatedCustomIds: [],
      presentExcludedIds: ["beta-model"],
    });

    // Outdated custom model (label changed in Paseo vs saved custom entry).
    const outdated = evaluateManualCatalogDrift(
      [{ ...astra, label: "Old Label" }],
      [astra],
      [],
      undefined,
    );
    expect(outdated).toEqual({
      hasDrift: true,
      missingCustomIds: [],
      outdatedCustomIds: ["gpt-6.3-astra"],
      presentExcludedIds: [],
    });
  });
});
