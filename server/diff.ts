import { diffCounts, type ModelDiffField, type PaseoModel } from "../shared/model";
import { ModelSyncError } from "./errors";

export type ModelDiff = {
  added: string[];
  removed: string[];
  changed: { id: string; fields: ModelDiffField[] }[];
  unchanged: string[];
  kept: string[];
  /** Every affected model with its change kind, in the order the sync result presents it. */
  changes: ModelChange[];
  next: PaseoModel[];
  reordered: boolean;
};

export type ModelChange =
  | { change: "added" | "unchanged"; model: PaseoModel }
  | { change: "changed"; model: PaseoModel; fields: ModelDiffField[] }
  | { change: "removed"; model: PaseoModel };

/** True when two values are deeply equal. A missing key and an `undefined` key are equal. */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (a === null || b === null) return false;
  if (typeof a !== typeof b) return false;

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }

  if (typeof a === "object" && typeof b === "object") {
    const aObject = a as Record<string, unknown>;
    const bObject = b as Record<string, unknown>;
    const keys = new Set<string>([
      ...Object.keys(aObject).filter((key) => aObject[key] !== undefined),
      ...Object.keys(bObject).filter((key) => bObject[key] !== undefined),
    ]);
    for (const key of keys) {
      if (!deepEqual(aObject[key], bObject[key])) return false;
    }
    return true;
  }

  return false;
}

/** `isDefault: false` and an absent flag mean the same thing to Paseo. */
function isDefaultFlag(value: { isDefault?: boolean }): boolean {
  return value.isDefault === true;
}

function sameThinkingOptions(
  current: PaseoModel["thinkingOptions"],
  desired: PaseoModel["thinkingOptions"],
): boolean {
  if (current === undefined || desired === undefined) return current === desired;
  if (current.length !== desired.length) return false;
  return current.every((option, index) => {
    const other = desired[index]!;
    return (
      deepEqual({ ...option, isDefault: undefined }, { ...other, isDefault: undefined }) &&
      isDefaultFlag(option) === isDefaultFlag(other)
    );
  });
}

/** Top-level keys compared for an existing model. Order is stable and matches MODEL_DIFF_FIELDS. */
function changedFields(current: PaseoModel, desired: PaseoModel): ModelDiffField[] {
  const fields: ModelDiffField[] = [];
  if (current.label !== desired.label) fields.push("label");
  if (current.description !== desired.description) fields.push("description");
  if (isDefaultFlag(current) !== isDefaultFlag(desired)) fields.push("isDefault");
  if (!sameThinkingOptions(current.thinkingOptions, desired.thinkingOptions)) {
    fields.push("thinkingOptions");
  }
  return fields;
}

/** A detached copy so callers never see `next` share mutable state with the inputs. */
function cloneModel(model: PaseoModel): PaseoModel {
  const copy: PaseoModel = { ...model };
  if (model.thinkingOptions !== undefined) {
    copy.thinkingOptions = model.thinkingOptions.map((option) => ({ ...option }));
  }
  return copy;
}

function assertUniqueIds(models: readonly PaseoModel[], side: string): void {
  const seen = new Set<string>();
  for (const { id } of models) {
    if (seen.has(id)) {
      throw new ModelSyncError(`${side}包含重复 ID`);
    }
    seen.add(id);
  }
}

export function diffModels(
  current: PaseoModel[] | undefined,
  desired: PaseoModel[],
  additional: PaseoModel[] = [],
): ModelDiff {
  const base = current ?? [];
  assertUniqueIds(desired, "源模型列表");
  assertUniqueIds(base, "Paseo 当前配置");
  assertUniqueIds(additional, "Paseo 附加配置");
  const configured = new Map(base.map((model) => [model.id, model]));
  const overlayDefaults = new Set(additional.filter(m => m.isDefault).map(m => m.id));
  for (const model of additional) {
    configured.set(model.id, { ...configured.get(model.id), ...model });
  }
  const desiredIds = new Set(desired.map((model) => model.id));
  const removed = [...configured.keys()].filter(id => !desiredIds.has(id));
  const added: string[] = [];
  const changed: ModelDiff["changed"] = [];
  const unchanged: string[] = [];
  const changes: ModelChange[] = [];
  const common = [...configured.keys()].filter(id => desiredIds.has(id));
  let commonIndex = 0;
  let reordered = false;
  for (const model of desired) {
    const previous = configured.get(model.id);
    if (!previous) {
      added.push(model.id);
      changes.push({ change: "added", model: cloneModel(model) });
      continue;
    }
    if (common[commonIndex++] !== model.id) reordered = true;
    const fields = changedFields(overlayDefaults.size ? { ...previous, isDefault: overlayDefaults.has(model.id) } : previous, model);
    if (fields.length) {
      changed.push({ id: model.id, fields });
      changes.push({ change: "changed", model: cloneModel(model), fields });
    } else {
      unchanged.push(model.id);
      changes.push({ change: "unchanged", model: cloneModel(model) });
    }
  }
  // Removed models are listed after the catalog that survives, in their previous order.
  for (const id of removed) {
    const previous = configured.get(id);
    if (previous) changes.push({ change: "removed", model: cloneModel(previous) });
  }
  return { added, removed, changed, unchanged, kept: [], changes, reordered, next: desired.map(cloneModel) };
}

export { diffCounts };

export function summarizeDiff(diff: ModelDiff): string {
  const counts = diffCounts(diff);
  return `新增 ${counts.added}，更新 ${counts.changed}，移除 ${counts.removed}，保留 ${counts.kept}，未变 ${counts.unchanged}`;
}

/** Read-back must match the whole array, including order and any unexpected extra IDs. */
export function sameModels(current: PaseoModel[] | undefined, desired: PaseoModel[]): boolean {
  return (
    current !== undefined &&
    current.length === desired.length &&
    current.every((model, index) => {
      const other = desired[index]!;
      return model.id === other.id && changedFields(model, other).length === 0;
    })
  );
}
