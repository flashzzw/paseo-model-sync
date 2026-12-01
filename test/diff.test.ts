import { describe, expect, it } from "vitest";
import type { PaseoModel } from "../shared/model";
import { diffModels, summarizeDiff, type ModelDiff } from "../server/diff";

function model(id: string, label = id.toUpperCase(), extra: Partial<PaseoModel> = {}): PaseoModel {
  return { id, label, ...extra };
}

function ids(models: PaseoModel[]): string[] {
  return models.map((entry) => entry.id);
}

describe("diffModels", () => {
  it("rejects duplicate IDs in every input list", () => {
    expect(() => diffModels([], [model("a"), model("a", "Later", { isDefault: true })]))
      .toThrow("源模型列表包含重复 ID");
    expect(() => diffModels([model("manual"), model("manual")], [model("a")]))
      .toThrow("Paseo 当前配置包含重复 ID");
    expect(() => diffModels([], [model("a")], [model("legacy"), model("legacy")]))
      .toThrow("Paseo 附加配置包含重复 ID");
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

    expect(diff).toMatchObject({
      added: ["new"],
      removed: ["manual"],
      changed: [{ id: "example", fields: ["label", "isDefault"] }],
      unchanged: [],
      kept: [],
      reordered: false,
    });
    expect(diff.next).toEqual([
      model("example", "Example", { isDefault: true }),
      model("new"),
    ]);
    expect(diff.changes).toEqual([
      { change: "changed", model: model("example", "Example", { isDefault: true }), fields: ["label", "isDefault"] },
      { change: "added", model: model("new") },
      { change: "removed", model: model("manual", "Manual", { isDefault: true }) },
    ]);
  });

  it("reports order-only changes when the IDs and model values are otherwise equal", () => {
    const diff = diffModels([model("a"), model("b"), model("c")], [
      model("c"),
      model("a"),
      model("b"),
    ]);

    expect(diff).toMatchObject({
      added: [],
      removed: [],
      changed: [],
      unchanged: ["c", "a", "b"],
      kept: [],
      reordered: true,
    });
    expect(ids(diff.next)).toEqual(["c", "a", "b"]);
  });

  it("merges legacy additionalModels for comparison and removes every unmatched ID", () => {
    const diff = diffModels(
      [model("a", "Base")],
      [model("a", "Base")],
      [model("a", "Overlay override"), model("legacy")],
    );

    expect(diff).toMatchObject({
      added: [],
      removed: ["legacy"],
      changed: [{ id: "a", fields: ["label"] }],
      unchanged: [],
      kept: [],
      reordered: false,
    });
    expect(diff.next).toEqual([model("a", "Base")]);
  });

  it("treats absent and false default flags as equal", () => {
    const diff = diffModels(
      [model("a", "A", {
        isDefault: false,
        thinkingOptions: [{ id: "low", label: "Low", isDefault: false }],
      })],
      [model("a", "A", { thinkingOptions: [{ id: "low", label: "Low" }] })],
    );

    expect(diff.changed).toEqual([]);
    expect(diff.unchanged).toEqual(["a"]);
    expect(diff.reordered).toBe(false);
  });

  it("treats thinkingOptions order as meaningful", () => {
    const diff = diffModels(
      [model("m", "M", {
        thinkingOptions: [{ id: "low", label: "Low" }, { id: "high", label: "High" }],
      })],
      [model("m", "M", {
        thinkingOptions: [{ id: "high", label: "High" }, { id: "low", label: "Low" }],
      })],
    );

    expect(diff.changed).toEqual([{ id: "m", fields: ["thinkingOptions"] }]);
  });

  it("reports a no-op only when models and order already match", () => {
    const desired = [model("a"), model("b")];
    const diff = diffModels(desired, desired);

    expect(diff).toMatchObject({
      added: [],
      removed: [],
      changed: [],
      unchanged: ["a", "b"],
      kept: [],
      reordered: false,
    });
    expect(diff.next).toEqual(desired);
  });

  it("does not mutate inputs and returns detached model data", () => {
    const current = [model("a")];
    const desired = [model("b", "B", {
      thinkingOptions: [{ id: "high", label: "High" }],
    })];
    const before = structuredClone({ current, desired });

    const diff = diffModels(current, desired);

    expect({ current, desired }).toEqual(before);
    expect(diff.next[0]).not.toBe(desired[0]);
    expect(diff.next[0]?.thinkingOptions?.[0]).not.toBe(desired[0]?.thinkingOptions?.[0]);
  });

  it("treats an undefined current list as empty", () => {
    const diff = diffModels(undefined, [model("a"), model("b")]);
    expect(diff.added).toEqual(["a", "b"]);
    expect(diff.removed).toEqual([]);
    expect(ids(diff.next)).toEqual(["a", "b"]);
  });
});

describe("summarizeDiff", () => {
  it("renders one localized summary line", () => {
    const diff: ModelDiff = {
      added: ["a", "b"],
      removed: ["c"],
      changed: [{ id: "d", fields: ["label"] }],
      unchanged: ["e", "f"],
      kept: [],
      changes: [],
      reordered: true,
      next: [],
    };

    expect(summarizeDiff(diff)).toBe("新增 2，更新 1，移除 1，保留 0，未变 2");
  });
});
