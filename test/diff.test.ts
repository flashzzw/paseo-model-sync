import { describe, expect, it } from "vitest";
import type { PaseoModel } from "../shared/model";
import { diffModels, ownedAfterSync, summarizeDiff, type ModelDiff } from "../server/diff";

function ids(models: PaseoModel[]): string[] {
  return models.map((model) => model.id);
}

function snapshot<T>(value: T): T {
  return structuredClone(value);
}

describe("diffModels", () => {
  it("rejects every duplicate source id before resolving defaults", () => {
    const current: PaseoModel[] = [{ id: "manual", label: "Manual", isDefault: true }];
    const desired: PaseoModel[] = [
      { id: "a", label: "First A" },
      { id: "b", label: "First B" },
      { id: "a", label: "Second A", isDefault: true },
      { id: "a", label: "Third A" },
      { id: "b", label: "Second B" },
    ];
    const before = snapshot({ current, desired });

    expect(() => diffModels(current, desired, undefined)).toThrow("源模型包含重复 id");
    expect({ current, desired }).toStrictEqual(before);
  });

  it("rejects every duplicate current id instead of normalizing the list", () => {
    const current: PaseoModel[] = [
      { id: "manual", label: "First manual" },
      { id: "synced", label: "First synced" },
      { id: "manual", label: "Second manual" },
      { id: "synced", label: "Second synced" },
    ];
    expect(() => diffModels(current, [{ id: "synced", label: "Synced" }], ["synced"]))
      .toThrow("Paseo 当前配置包含重复 id");
  });

  it("treats an explicit isDefault: false as equal to an absent flag", () => {
    // Real Paseo configs (written by other tools) spell non-defaults as isDefault: false.
    const current: PaseoModel[] = [
      { id: "a", label: "A", isDefault: false, thinkingOptions: [{ id: "low", label: "Low", isDefault: false }] },
    ];
    const desired: PaseoModel[] = [{ id: "a", label: "A", thinkingOptions: [{ id: "low", label: "Low" }] }];

    const diff = diffModels(current, desired, undefined);

    expect(diff.changed).toEqual([]);
    expect(diff.unchanged).toEqual(["a"]);
  });

  it("appends new ids at the end in desired order and keeps existing positions", () => {
    const current: PaseoModel[] = [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ];
    const desired: PaseoModel[] = [
      { id: "a", label: "A" },
      { id: "c", label: "C" },
      { id: "b", label: "B" },
      { id: "d", label: "D" },
    ];

    const diff = diffModels(current, desired, []);

    expect(diff.added).toEqual(["c", "d"]);
    expect(diff.unchanged).toEqual(["a", "b"]);
    expect(diff.changed).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(diff.kept).toEqual([]);
    expect(ids(diff.next)).toEqual(["a", "b", "c", "d"]);
  });

  it("replaces an existing id with the desired entry in its current position", () => {
    const current: PaseoModel[] = [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
      { id: "c", label: "C" },
    ];
    const desired: PaseoModel[] = [{ id: "b", label: "B2", description: "new" }];

    const diff = diffModels(current, desired, []);

    expect(ids(diff.next)).toEqual(["a", "b", "c"]);
    expect(diff.next[1]).toEqual({ id: "b", label: "B2", description: "new" });
    expect(diff.changed).toEqual([{ id: "b", fields: ["label", "description"] }]);
    expect(diff.unchanged).toEqual([]);
    expect(diff.kept).toEqual(["a", "c"]);
  });

  it("reports every changed top-level field in a stable order", () => {
    const current: PaseoModel[] = [
      {
        id: "m",
        label: "Old",
        description: "old",
        isDefault: false,
        thinkingOptions: [{ id: "t", label: "Low" }],
      },
    ];
    const desired: PaseoModel[] = [
      {
        id: "m",
        label: "New",
        description: "new",
        isDefault: true,
        thinkingOptions: [{ id: "t", label: "High" }],
      },
    ];

    const diff = diffModels(current, desired, ["m"]);

    expect(diff.changed).toEqual([
      { id: "m", fields: ["label", "description", "isDefault", "thinkingOptions"] },
    ]);
    expect(diff.unchanged).toEqual([]);
  });

  it("treats a missing field and an undefined field as equal", () => {
    const current: PaseoModel[] = [
      { id: "a", label: "A", description: undefined, thinkingOptions: undefined },
      { id: "b", label: "B" },
    ];
    const desired: PaseoModel[] = [
      { id: "a", label: "A" },
      { id: "b", label: "B", description: undefined },
    ];

    const diff = diffModels(current, desired, []);

    expect(diff.changed).toEqual([]);
    expect(diff.unchanged).toEqual(["a", "b"]);
  });

  it("deep-compares thinkingOptions by value, ignoring object key order and undefined keys", () => {
    const current: PaseoModel[] = [
      {
        id: "m",
        label: "M",
        thinkingOptions: [{ id: "t1", label: "Low", description: undefined, isDefault: true }],
      },
    ];
    const desired: PaseoModel[] = [
      {
        id: "m",
        label: "M",
        thinkingOptions: [{ label: "Low", id: "t1", isDefault: true }],
      },
    ];

    const diff = diffModels(current, desired, []);

    expect(diff.changed).toEqual([]);
    expect(diff.unchanged).toEqual(["m"]);
  });

  it("treats thinkingOptions array order as meaningful", () => {
    const current: PaseoModel[] = [
      {
        id: "m",
        label: "M",
        thinkingOptions: [
          { id: "t1", label: "Low" },
          { id: "t2", label: "High" },
        ],
      },
    ];
    const desired: PaseoModel[] = [
      {
        id: "m",
        label: "M",
        thinkingOptions: [
          { id: "t2", label: "High" },
          { id: "t1", label: "Low" },
        ],
      },
    ];

    const diff = diffModels(current, desired, []);

    expect(diff.changed).toEqual([{ id: "m", fields: ["thinkingOptions"] }]);
  });

  it("drops only owned entries that are absent from desired", () => {
    const current: PaseoModel[] = [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
      { id: "c", label: "C" },
    ];
    const desired: PaseoModel[] = [{ id: "b", label: "B" }];

    const diff = diffModels(current, desired, ["a"]);

    expect(diff.removed).toEqual(["a"]);
    expect(diff.kept).toEqual(["c"]);
    expect(ids(diff.next)).toEqual(["b", "c"]);
  });

  it("keeps every entry when owned is undefined", () => {
    const current: PaseoModel[] = [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ];

    const diff = diffModels(current, [], undefined);

    expect(diff.removed).toEqual([]);
    expect(diff.kept).toEqual(["a", "b"]);
    expect(ids(diff.next)).toEqual(["a", "b"]);
  });

  it("clears a kept entry's default when desired introduces a default", () => {
    const current: PaseoModel[] = [
      { id: "keep", label: "Keep", isDefault: true },
      { id: "gone", label: "Gone", isDefault: true },
    ];
    const desired: PaseoModel[] = [{ id: "main", label: "Main", isDefault: true }];
    const before = snapshot(current);

    const diff = diffModels(current, desired, ["gone"]);

    expect(diff.removed).toEqual(["gone"]);
    expect(diff.kept).toEqual(["keep"]);
    expect(diff.added).toEqual(["main"]);
    expect(diff.changed).toEqual([{ id: "keep", fields: ["isDefault"] }]);
    expect(diff.next.find((model) => model.id === "keep")?.isDefault).toBeUndefined();
    expect(current).toEqual(before);
  });

  it("leaves a kept default alone when desired has no default", () => {
    const current: PaseoModel[] = [{ id: "keep", label: "Keep", isDefault: true }];

    const diff = diffModels(current, [{ id: "main", label: "Main" }], []);

    expect(diff.changed).toEqual([]);
    expect(diff.next.find((model) => model.id === "keep")?.isDefault).toBe(true);
  });

  it("leaves a kept entry with an explicit false default flag untouched", () => {
    const current: PaseoModel[] = [{ id: "keep", label: "Keep", isDefault: false }];
    const desired: PaseoModel[] = [{ id: "main", label: "Main", isDefault: true }];

    const diff = diffModels(current, desired, undefined);

    expect(diff.kept).toEqual(["keep"]);
    expect(diff.changed).toEqual([]);
    expect(diff.next[0]).toStrictEqual({ id: "keep", label: "Keep", isDefault: false });
    const second = diffModels(diff.next, desired, undefined);
    expect(second.changed).toEqual([]);
    expect(second.next).toStrictEqual(diff.next);
  });

  it("does not mutate inputs and returns detached models", () => {
    const current: PaseoModel[] = [
      {
        id: "a",
        label: "A",
        isDefault: true,
        thinkingOptions: [{ id: "t", label: "Low" }],
      },
    ];
    const desired: PaseoModel[] = [
      { id: "b", label: "B", thinkingOptions: [{ id: "u", label: "High" }] },
    ];
    const owned = ["a"] as const;
    const currentBefore = snapshot(current);
    const desiredBefore = snapshot(desired);
    const ownedBefore = [...owned];

    const diff = diffModels(current, desired, owned);

    expect(current).toEqual(currentBefore);
    expect(desired).toEqual(desiredBefore);
    expect([...owned]).toEqual(ownedBefore);
    const added = diff.next.find((model) => model.id === "b");
    expect(added).not.toBe(desired[0]);
    expect(added?.thinkingOptions?.[0]).not.toBe(desired[0]?.thinkingOptions?.[0]);
  });

  it("treats an undefined current list as empty", () => {
    const desired: PaseoModel[] = [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ];

    const diff = diffModels(undefined, desired, ["x"]);

    expect(diff.added).toEqual(["a", "b"]);
    expect(diff.removed).toEqual([]);
    expect(diff.kept).toEqual([]);
    expect(diff.unchanged).toEqual([]);
    expect(ids(diff.next)).toEqual(["a", "b"]);
  });

  it("is idempotent: a second run reports no changes and returns an equal list", () => {
    const current: PaseoModel[] = [
      { id: "a", label: "A", isDefault: true },
      {
        id: "b",
        label: "B",
        thinkingOptions: [
          { id: "t1", label: "Low" },
          { id: "t2", label: "High" },
        ],
      },
    ];
    const desired: PaseoModel[] = [
      { id: "a", label: "A2", isDefault: true },
      { id: "c", label: "C" },
    ];
    const owned = ["b"];

    const first = diffModels(current, desired, owned);
    const second = diffModels(first.next, desired, owned);

    expect(second.added).toEqual([]);
    expect(second.removed).toEqual([]);
    expect(second.changed).toEqual([]);
    expect(second.unchanged).toEqual(["a", "c"]);
    expect(second.next).toEqual(first.next);
  });
});

describe("ownedAfterSync", () => {
  it("owns added, changed and unchanged source IDs but never a kept default or removed ID", () => {
    const previouslyOwned = ["removed", "changed", "unchanged", "already-missing"];
    const diff = diffModels([
      { id: "manual", label: "Manual", isDefault: true },
      { id: "removed", label: "Removed" },
      { id: "changed", label: "Old label" },
      { id: "unchanged", label: "Unchanged" },
    ], [
      { id: "changed", label: "New label" },
      { id: "unchanged", label: "Unchanged" },
      { id: "added", label: "Added", isDefault: true },
    ], previouslyOwned);

    expect(diff.changed).toContainEqual({ id: "manual", fields: ["isDefault"] });
    expect(ownedAfterSync(diff, previouslyOwned)).toEqual(["changed", "unchanged", "added"]);
    expect(previouslyOwned).toEqual(["removed", "changed", "unchanged", "already-missing"]);
  });

  it("starts ownership from the desired IDs on the first sync", () => {
    const diff = diffModels([{ id: "manual", label: "Manual" }], [{ id: "new", label: "New" }], undefined);
    expect(ownedAfterSync(diff, undefined)).toEqual(["new"]);
  });
});

describe("summarizeDiff", () => {
  it("renders counts as one Chinese line", () => {
    const diff: ModelDiff = {
      added: ["a", "b"],
      removed: [],
      changed: [{ id: "c", fields: ["label"] }],
      unchanged: ["d", "e", "f", "g", "h"],
      kept: ["i", "j", "k"],
      next: [],
    };

    expect(summarizeDiff(diff)).toBe("新增 2，修改 1，删除 0，保留 3，未变 5");
  });
});
