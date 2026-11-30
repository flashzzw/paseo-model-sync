import { diffCounts, type ModelDiffField, type PaseoModel } from "../shared/model";
import { ModelSyncError } from "./errors";

export type ModelDiff = {
  added: string[];
  removed: string[];
  changed: { id: string; fields: ModelDiffField[] }[];
  unchanged: string[];
  kept: string[];
  next: PaseoModel[];
};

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
  owned: readonly string[] | undefined,
): ModelDiff {
  const currentModels = current ?? [];
  assertUniqueIds(desired, "源模型列表");
  assertUniqueIds(currentModels, "Paseo 当前配置");

  const ownedIds = owned === undefined ? undefined : new Set(owned);
  const desiredHasDefault = desired.some((model) => model.isDefault === true);
  const desiredById = new Map(desired.map((model) => [model.id, model]));
  const currentIds = new Set(currentModels.map((model) => model.id));
  const added: string[] = [];
  const removed: string[] = [];
  const changed: { id: string; fields: ModelDiffField[] }[] = [];
  const unchanged: string[] = [];
  const kept: string[] = [];
  const next: PaseoModel[] = [];
  const defaultCleared: string[] = [];

  for (const model of currentModels) {
    const match = desiredById.get(model.id);
    if (match !== undefined) {
      const fields = changedFields(model, match);
      if (fields.length === 0) {
        unchanged.push(model.id);
      } else {
        changed.push({ id: model.id, fields });
      }
      next.push(cloneModel(match));
      continue;
    }

    if (ownedIds !== undefined && ownedIds.has(model.id)) {
      removed.push(model.id);
      continue;
    }

    kept.push(model.id);
    const copy = cloneModel(model);
    if (desiredHasDefault && copy.isDefault === true) {
      delete copy.isDefault;
      defaultCleared.push(model.id);
    }
    next.push(copy);
  }

  for (const model of desired) {
    if (currentIds.has(model.id)) continue;
    added.push(model.id);
    next.push(cloneModel(model));
  }

  // A new desired default displaces the default on entries we left alone.
  for (const id of defaultCleared) {
    changed.push({ id, fields: ["isDefault"] });
  }

  return { added, removed, changed, unchanged, kept, next };
}

export { diffCounts };

export function summarizeDiff(diff: ModelDiff): string {
  const counts = diffCounts(diff);
  return `新增 ${counts.added}，更新 ${counts.changed}，移除 ${counts.removed}，保留 ${counts.kept}，未变 ${counts.unchanged}`;
}

export function hasChanges(diff: ModelDiff): boolean {
  return diff.added.length > 0 || diff.removed.length > 0 || diff.changed.length > 0;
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

/** Rebuild ownership from desired IDs. Even a kept default listed in `changed` remains user-owned. */
export function ownedAfterSync(diff: ModelDiff): string[] {
  const kept = new Set(diff.kept);
  return diff.next.filter(({ id }) => !kept.has(id)).map(({ id }) => id);
}
