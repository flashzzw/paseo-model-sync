import { describe, expect, it } from "vitest";
import { mergeCatalogModels, type PaseoModel } from "../shared/model";
import { diffModels } from "../server/diff";
import { ModelSyncError } from "../server/errors";

function model(id: string, label = id.toUpperCase(), extra: Partial<PaseoModel> = {}): PaseoModel {
  return { id, label, ...extra };
}

function ids(models: readonly PaseoModel[]): string[] {
  return models.map((entry) => entry.id);
}

function catchDiagnostic(fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ModelSyncError);
    return (error as ModelSyncError).diagnostic;
  }
  throw new Error("Expected ModelSyncError");
}

describe("mergeCatalogModels", () => {
  it("overlays additionalModels by ID without double-counting and appends new ones", () => {
    const merged = mergeCatalogModels(
      [model("a", "Base A"), model("b", "Base B")],
      [model("a", "Overlay A"), model("c", "Extra C")],
    );
    expect(merged).toEqual([
      model("a", "Overlay A"),
      model("b", "Base B"),
      model("c", "Extra C"),
    ]);
  });
});

describe("diffModels", () => {
  it("rejects duplicate IDs in every input list with structured diagnostics", () => {
    expect(catchDiagnostic(() => diffModels([], [model("a"), model("a", "Later")]))).toEqual({
      code: "duplicate_model_ids",
      params: { side: "source" },
    });
    expect(catchDiagnostic(() => diffModels([model("m"), model("m")], [model("a")]))).toEqual({
      code: "duplicate_model_ids",
      params: { side: "current" },
    });
    expect(
      catchDiagnostic(() => diffModels([], [model("a")], [model("legacy"), model("legacy")])),
    ).toEqual({
      code: "duplicate_model_ids",
      params: { side: "additional" },
    });
  });

  it("uses the complete desired list as the replacement result", () => {
    const diff = diffModels(
      [
        model("manual", "Manual", { isDefault: true }),
        model("example", "Edited in Paseo"),
      ],
      [
        model("example", "Example", { isDefault: true }),
        model("new"),
      ],
    );

    expect(diff.counts).toEqual({ added: 1, changed: 1, removed: 1, unchanged: 0 });
    expect(diff.reordered).toBe(false);
    expect(diff.next).toEqual([
      model("example", "Example", { isDefault: true }),
      model("new"),
    ]);
    expect(diff.models).toEqual([
      { change: "changed", model: model("example", "Example", { isDefault: true }), fields: ["label", "isDefault"] },
      { change: "added", model: model("new") },
      { change: "removed", model: model("manual", "Manual", { isDefault: true }) },
    ]);
  });

  it("reports order-only changes when IDs and model values are otherwise equal", () => {
    const diff = diffModels([model("a"), model("b"), model("c")], [
      model("c"),
      model("a"),
      model("b"),
    ]);

    expect(diff.counts).toEqual({ added: 0, changed: 0, removed: 0, unchanged: 3 });
    expect(diff.reordered).toBe(true);
    expect(ids(diff.next)).toEqual(["c", "a", "b"]);
  });

  it("merges legacy additionalModels for comparison and removes every unmatched ID", () => {
    const diff = diffModels(
      [model("a", "Base")],
      [model("a", "Base")],
      [model("a", "Overlay override"), model("legacy")],
    );

    expect(diff.counts).toEqual({ added: 0, changed: 1, removed: 1, unchanged: 0 });
    expect(diff.models).toEqual([
      { change: "changed", model: model("a", "Base"), fields: ["label"] },
      { change: "removed", model: model("legacy") },
    ]);
    expect(diff.next).toEqual([model("a", "Base")]);
  });

  it("treats absent and false default flags as equal", () => {
    const diff = diffModels(
      [
        model("a", "A", {
          isDefault: false,
          thinkingOptions: [{ id: "low", label: "Low", isDefault: false }],
        }),
      ],
      [model("a", "A", { thinkingOptions: [{ id: "low", label: "Low" }] })],
    );

    expect(diff.counts).toEqual({ added: 0, changed: 0, removed: 0, unchanged: 1 });
    expect(diff.reordered).toBe(false);
  });

  it("treats thinkingOptions order as meaningful", () => {
    const diff = diffModels(
      [
        model("m", "M", {
          thinkingOptions: [
            { id: "low", label: "Low" },
            { id: "high", label: "High" },
          ],
        }),
      ],
      [
        model("m", "M", {
          thinkingOptions: [
            { id: "high", label: "High" },
            { id: "low", label: "Low" },
          ],
        }),
      ],
    );

    expect(diff.models).toEqual([
      {
        change: "changed",
        model: model("m", "M", {
          thinkingOptions: [
            { id: "high", label: "High" },
            { id: "low", label: "Low" },
          ],
        }),
        fields: ["thinkingOptions"],
      },
    ]);
  });

  it("does not mutate inputs and returns detached model data", () => {
    const current = [model("a")];
    const desired = [
      model("b", "B", {
        thinkingOptions: [{ id: "high", label: "High" }],
      }),
    ];
    const before = structuredClone({ current, desired });

    const diff = diffModels(current, desired);

    expect({ current, desired }).toEqual(before);
    expect(diff.next[0]).not.toBe(desired[0]);
    expect(diff.next[0]?.thinkingOptions?.[0]).not.toBe(desired[0]?.thinkingOptions?.[0]);
  });

  it("treats an undefined current list as empty", () => {
    const diff = diffModels(undefined, [model("a"), model("b")]);
    expect(diff.counts).toEqual({ added: 2, changed: 0, removed: 0, unchanged: 0 });
    expect(ids(diff.next)).toEqual(["a", "b"]);
  });
});
