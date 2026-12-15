import {
  countPreviewModels,
  mergeCatalogModels,
  sameModelMetadata,
  type DiffCounts,
  type ModelDiffField,
  type PaseoModel,
  type PreviewModel,
} from "../shared/model";
import { diagnosticError } from "./errors";

export type ModelDiff = {
  /** Every affected model with its change kind, in the order the sync result presents it. */
  models: PreviewModel[];
  counts: DiffCounts;
  next: PaseoModel[];
  reordered: boolean;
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
  if (!sameModelMetadata(current.metadata, desired.metadata)) fields.push("metadata");
  return fields;
}

/** A detached copy so callers never see `next` share mutable state with the inputs. */
function cloneModel(model: PaseoModel): PaseoModel {
  const copy: PaseoModel = { ...model };
  if (model.thinkingOptions !== undefined) {
    copy.thinkingOptions = model.thinkingOptions.map((option) => ({ ...option }));
  }
  if (model.metadata !== undefined) {
    copy.metadata = {
      ...model.metadata,
      ...(model.metadata.modalitiesInput ? { modalitiesInput: [...model.metadata.modalitiesInput] } : {}),
      ...(model.metadata.modalitiesOutput ? { modalitiesOutput: [...model.metadata.modalitiesOutput] } : {}),
    };
  }
  return copy;
}

function assertUniqueIds(models: readonly PaseoModel[], side: "source" | "current" | "additional"): void {
  const seen = new Set<string>();
  for (const { id } of models) {
    if (seen.has(id)) {
      throw diagnosticError("duplicate_model_ids", { side });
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
  assertUniqueIds(desired, "source");
  assertUniqueIds(base, "current");
  assertUniqueIds(additional, "additional");

  const effective = mergeCatalogModels(base, additional);
  const configured = new Map(effective.map((model) => [model.id, model]));
  const desiredIds = new Set(desired.map((model) => model.id));
  const common = effective.map((model) => model.id).filter((id) => desiredIds.has(id));

  let commonIndex = 0;
  let reordered = false;
  const models: PreviewModel[] = [];

  for (const model of desired) {
    const previous = configured.get(model.id);
    if (!previous) {
      models.push({ change: "added", model: cloneModel(model) });
      continue;
    }
    if (common[commonIndex++] !== model.id) reordered = true;
    const fields = changedFields(previous, model);
    if (fields.length > 0) {
      models.push({ change: "changed", model: cloneModel(model), fields });
    } else {
      models.push({ change: "unchanged", model: cloneModel(model) });
    }
  }

  // Removed models appear after the catalog that survives, in their previous order.
  for (const previous of effective) {
    if (!desiredIds.has(previous.id)) {
      models.push({ change: "removed", model: cloneModel(previous) });
    }
  }

  return {
    models,
    counts: countPreviewModels(models),
    reordered,
    next: desired.map(cloneModel),
  };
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
