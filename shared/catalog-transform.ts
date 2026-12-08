import type { PaseoModel, PaseoThinkingOption } from "./model";
import type { ModelSortMode, ProviderPreferences } from "./settings";

export interface CatalogTransformOptions {
  readonly modelSortMode?: ModelSortMode;
  readonly modelOrder?: readonly string[];
  readonly modelThinkingDefaults?: Readonly<Record<string, string>>;
}

export interface CatalogTransformResult {
  readonly models: PaseoModel[];
  readonly dedupedCount: number;
}

/**
 * Deduplicates models by exact `id`, keeping first-seen order while merging `isDefault`
 * and filling missing metadata (`description`, `thinkingOptions`) from duplicate entries.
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
  return {
    ...(pref.modelSortMode !== undefined ? { modelSortMode: pref.modelSortMode } : {}),
    ...(pref.modelOrder !== undefined ? { modelOrder: pref.modelOrder } : {}),
    ...(pref.modelThinkingDefaults !== undefined
      ? { modelThinkingDefaults: pref.modelThinkingDefaults }
      : {}),
  };
}

/**
 * Complete post-source catalog transform pipeline: deduplicate → sort → apply default thinking effort.
 */
export function transformCatalogModels(
  rawModels: readonly PaseoModel[],
  options: CatalogTransformOptions = {},
): CatalogTransformResult {
  const { models: deduped, dedupedCount } = deduplicateCatalogModels(rawModels);
  const sorted = sortCatalogModels(deduped, options.modelSortMode, options.modelOrder);
  const models = applyThinkingDefaults(sorted, options.modelThinkingDefaults);
  return { models, dedupedCount };
}
