import type { PaseoModel, PaseoThinkingOption } from "./model";
import type { ModelSortMode, ProviderPreferences } from "./settings";

export interface CatalogTransformOptions {
  readonly customModels?: readonly PaseoModel[];
  readonly excludedModelIds?: readonly string[];
  readonly modelSortMode?: ModelSortMode;
  readonly modelOrder?: readonly string[];
  readonly modelThinkingDefaults?: Readonly<Record<string, string>>;
}

export interface CatalogTransformResult {
  readonly models: PaseoModel[];
  readonly dedupedCount: number;
}

export interface ManualCatalogDrift {
  readonly hasDrift: boolean;
  readonly missingCustomIds: string[];
  readonly outdatedCustomIds: string[];
  readonly presentExcludedIds: string[];
}

function sameThinkingList(
  a: readonly PaseoThinkingOption[] | undefined,
  b: readonly PaseoThinkingOption[] | undefined,
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  return left.every((option, index) => {
    const other = right[index]!;
    return (
      option.id === other.id &&
      option.label === other.label &&
      (option.description ?? undefined) === (other.description ?? undefined) &&
      Boolean(option.isDefault) === Boolean(other.isDefault)
    );
  });
}

function sameManualModelShape(current: PaseoModel, desired: PaseoModel): boolean {
  return (
    current.id === desired.id &&
    current.label === desired.label &&
    (current.description ?? undefined) === (desired.description ?? undefined) &&
    (desired.isDefault !== true || current.isDefault === true) &&
    // Capabilities are not part of Paseo's live picker schema.
    sameThinkingList(current.thinkingOptions, desired.thinkingOptions)
  );
}

/**
 * Applies per-provider manual catalog edits on top of incoming models:
 * - Excludes IDs listed in `excludedModelIds` (unless explicitly overridden by `customModels`).
 * - Replaces matching IDs in-place with `customModels` and appends new `customModels` in order.
 * - If any custom model sets `isDefault: true`, clears `isDefault` on non-custom models.
 */
export function applyManualCatalogEdits(
  rawModels: readonly PaseoModel[],
  customModels?: readonly PaseoModel[],
  excludedModelIds?: readonly string[],
): PaseoModel[] {
  const hasCustom = Boolean(customModels && customModels.length > 0);
  const hasExcluded = Boolean(excludedModelIds && excludedModelIds.length > 0);
  if (!hasCustom && !hasExcluded) {
    return [...rawModels];
  }

  const customById = new Map<string, PaseoModel>();
  if (customModels) {
    for (const model of customModels) {
      customById.set(model.id, model);
    }
  }

  const excludedSet = new Set<string>();
  if (excludedModelIds) {
    for (const id of excludedModelIds) {
      if (!customById.has(id)) {
        excludedSet.add(id);
      }
    }
  }

  const emittedCustom = new Set<string>();
  const result: PaseoModel[] = [];

  for (const model of rawModels) {
    if (excludedSet.has(model.id)) continue;
    const override = customById.get(model.id);
    if (override) {
      if (!emittedCustom.has(override.id)) {
        emittedCustom.add(override.id);
        result.push(override);
      }
      continue;
    }
    result.push(model);
  }

  for (const [id, model] of customById) {
    if (!emittedCustom.has(id)) {
      emittedCustom.add(id);
      result.push(model);
    }
  }

  const customDefaults = new Set(
    [...customById.values()].filter((model) => model.isDefault === true).map((model) => model.id),
  );
  if (customDefaults.size === 0) {
    return result;
  }

  return result.map((model) => {
    if (customDefaults.has(model.id)) {
      return { ...model, isDefault: true };
    }
    if (model.isDefault) {
      const { isDefault: _removed, ...rest } = model;
      return rest;
    }
    return model;
  });
}

/**
 * Deduplicates models by exact `id`, keeping first-seen order while merging `isDefault`
 * and filling missing descriptions, thinking options, and capability fields from duplicates.
 */
export function deduplicateCatalogModels(
  rawModels: readonly PaseoModel[],
): CatalogTransformResult {
  const indexById = new Map<string, number>();
  const result: PaseoModel[] = [];
  let dedupedCount = 0;

  for (const model of rawModels) {
    const existingIdx = indexById.get(model.id);
    if (existingIdx === undefined) {
      indexById.set(model.id, result.length);
      result.push(model);
      continue;
    }

    dedupedCount += 1;
    const existing = result[existingIdx]!;
    const mergedDefault = existing.isDefault === true || model.isDefault === true;
    const mergedDescription =
      existing.description !== undefined && existing.description.trim() !== ""
        ? existing.description
        : model.description;
    const mergedThinking =
      existing.thinkingOptions && existing.thinkingOptions.length > 0
        ? existing.thinkingOptions
        : model.thinkingOptions;

    result[existingIdx] = {
      ...existing,
      ...(mergedDescription !== undefined ? { description: mergedDescription } : {}),
      ...(mergedDefault ? { isDefault: true } : {}),
      ...(mergedThinking !== undefined ? { thinkingOptions: mergedThinking } : {}),
      ...(existing.metadata || model.metadata ? {
        metadata: {
          ...model.metadata,
          ...Object.fromEntries(Object.entries(existing.metadata ?? {}).filter(([, value]) => value !== undefined)),
        },
      } : {}),
    };
  }

  return { models: result, dedupedCount };
}

/**
 * Deterministically orders models according to the provider's sort preference:
 * - `"source"`: preserves incoming source order.
 * - `"label-asc"`: sorts by case-insensitive natural label order, then by ID.
 * - `"custom"`: places IDs listed in `modelOrder` first in that exact order, then appends
 *   any newly discovered IDs in their original relative order.
 */
export function sortCatalogModels(
  models: readonly PaseoModel[],
  sortMode: ModelSortMode = "source",
  modelOrder?: readonly string[],
): PaseoModel[] {
  if (models.length <= 1 || sortMode === "source") {
    return [...models];
  }

  if (sortMode === "label-asc") {
    return [...models].sort((a, b) => {
      const byLabel = a.label.localeCompare(b.label, "en", {
        sensitivity: "base",
        numeric: true,
      });
      if (byLabel !== 0) return byLabel;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  }

  // custom order
  if (!modelOrder || modelOrder.length === 0) {
    return [...models];
  }

  const rank = new Map<string, number>();
  for (const id of modelOrder) {
    if (!rank.has(id)) {
      rank.set(id, rank.size);
    }
  }

  return models
    .map((model, originalIndex) => ({
      model,
      originalIndex,
      rank: rank.get(model.id),
    }))
    .sort((a, b) => {
      if (a.rank !== undefined && b.rank !== undefined) return a.rank - b.rank;
      if (a.rank !== undefined) return -1;
      if (b.rank !== undefined) return 1;
      return a.originalIndex - b.originalIndex;
    })
    .map((item) => item.model);
}

/**
 * Rewrites `thinkingOptions[].isDefault` for models that have a valid override in
 * `modelThinkingDefaults`. Unknown or unsupported thinking option IDs are ignored safely.
 */
export function applyThinkingDefaults(
  models: readonly PaseoModel[],
  modelThinkingDefaults?: Readonly<Record<string, string>>,
): PaseoModel[] {
  if (!modelThinkingDefaults || Object.keys(modelThinkingDefaults).length === 0) {
    return [...models];
  }

  return models.map((model) => {
    const targetEffort = Object.hasOwn(modelThinkingDefaults, model.id)
      ? modelThinkingDefaults[model.id]
      : undefined;
    if (!targetEffort || !model.thinkingOptions || model.thinkingOptions.length === 0) {
      return model;
    }
    if (!model.thinkingOptions.some((option) => option.id === targetEffort)) {
      return model;
    }
    const nextThinking: PaseoThinkingOption[] = model.thinkingOptions.map((option) => {
      const { isDefault: _ignored, ...rest } = option;
      return option.id === targetEffort ? { ...rest, isDefault: true } : rest;
    });
    return {
      ...model,
      thinkingOptions: nextThinking,
    };
  });
}

export function extractTransformOptions(
  pref: ProviderPreferences | undefined,
): CatalogTransformOptions {
  if (!pref) return {};
  const excludedModelIds = pref.excludedModels?.map((model) => model.id);
  return {
    ...(pref.customModels && pref.customModels.length > 0 ? { customModels: pref.customModels } : {}),
    ...(excludedModelIds && excludedModelIds.length > 0 ? { excludedModelIds } : {}),
    ...(pref.modelSortMode !== undefined ? { modelSortMode: pref.modelSortMode } : {}),
    ...(pref.modelOrder !== undefined ? { modelOrder: pref.modelOrder } : {}),
    ...(pref.modelThinkingDefaults !== undefined
      ? { modelThinkingDefaults: pref.modelThinkingDefaults }
      : {}),
  };
}

/**
 * Complete post-source catalog transform pipeline:
 * manual edits (exclude + add/override) → deduplicate → sort → apply default thinking effort.
 */
export function transformCatalogModels(
  rawModels: readonly PaseoModel[],
  options: CatalogTransformOptions = {},
): CatalogTransformResult {
  const edited = applyManualCatalogEdits(rawModels, options.customModels, options.excludedModelIds);
  const { models: deduped, dedupedCount } = deduplicateCatalogModels(edited);
  const sorted = sortCatalogModels(deduped, options.modelSortMode, options.modelOrder);
  const models = applyThinkingDefaults(sorted, options.modelThinkingDefaults);
  return { models, dedupedCount };
}

/**
 * Detects whether saved manual edits (`customModels` / `excludedModels`) are not reflected
 * in Paseo's live effective catalog (for example after an external plugin such as `codex-direct`
 * overwrote `providers.<id>.models` from `GET /models`).
 */
export function evaluateManualCatalogDrift(
  effectiveModels: readonly PaseoModel[],
  customModels?: readonly PaseoModel[],
  excludedModels?: readonly PaseoModel[],
  modelThinkingDefaults?: Readonly<Record<string, string>>,
): ManualCatalogDrift {
  const byId = new Map(effectiveModels.map((model) => [model.id, model]));
  const missingCustomIds: string[] = [];
  const outdatedCustomIds: string[] = [];
  const presentExcludedIds: string[] = [];

  const expectedCustom = applyThinkingDefaults(customModels ?? [], modelThinkingDefaults);
  const customIds = new Set<string>();
  for (const desired of expectedCustom) {
    customIds.add(desired.id);
    const live = byId.get(desired.id);
    if (!live) {
      missingCustomIds.push(desired.id);
    } else if (!sameManualModelShape(live, desired)) {
      outdatedCustomIds.push(desired.id);
    }
  }

  for (const excluded of excludedModels ?? []) {
    if (customIds.has(excluded.id)) continue;
    if (byId.has(excluded.id)) {
      presentExcludedIds.push(excluded.id);
    }
  }

  return {
    hasDrift:
      missingCustomIds.length > 0 ||
      outdatedCustomIds.length > 0 ||
      presentExcludedIds.length > 0,
    missingCustomIds,
    outdatedCustomIds,
    presentExcludedIds,
  };
}
