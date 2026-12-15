import { z } from "zod";

export const PaseoThinkingOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  isDefault: z.boolean().optional(),
});

// These values describe the model, not the availability or capabilities of a gateway.
export const ModelMetadataSchema = z.object({
  contextLimit: z.number().int().positive().optional(),
  inputLimit: z.number().int().positive().optional(),
  outputLimit: z.number().int().positive().optional(),
  modalitiesInput: z.array(z.string().min(1)).optional(),
  modalitiesOutput: z.array(z.string().min(1)).optional(),
  toolCall: z.boolean().optional(),
  attachment: z.boolean().optional(),
  costInput: z.number().nonnegative().optional(),
  costOutput: z.number().nonnegative().optional(),
});
export type ModelMetadata = z.output<typeof ModelMetadataSchema>;

/** Field order is normalized by the schema; optional/missing keys compare equally. */
export function sameModelMetadata(left: ModelMetadata | undefined, right: ModelMetadata | undefined): boolean {
  return JSON.stringify(ModelMetadataSchema.parse(left ?? {})) === JSON.stringify(ModelMetadataSchema.parse(right ?? {}));
}

export const PaseoModelSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
  isDefault: z.boolean().optional(),
  thinkingOptions: z.array(PaseoThinkingOptionSchema).optional(),
  metadata: ModelMetadataSchema.optional(),
});

export type PaseoModel = z.output<typeof PaseoModelSchema>;
export type PaseoThinkingOption = z.output<typeof PaseoThinkingOptionSchema>;

/** Paseo's provider schema accepts picker fields only; capabilities stay in plugin settings. */
export function toPaseoCatalog(models: readonly PaseoModel[]): PaseoModel[] {
  return models.map(({ metadata: _metadata, ...picker }) => picker);
}

/** Reattach saved capabilities when the editor opens a metadata-free live picker entry. */
export function restoreModelMetadata(model: PaseoModel, savedModels: readonly PaseoModel[]): PaseoModel {
  const metadata = savedModels.find((saved) => saved.id === model.id)?.metadata ?? model.metadata;
  return metadata ? { ...model, metadata } : model;
}

export const STANDARD_EFFORT_VALUES = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
] as const;

const EFFORT_LABELS: Record<string, string> = {
  auto: "Auto",
  default: "Default",
  none: "None",
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  ultra: "Ultra",
  persistent: "Persistent",
};

export function effortLabel(id: string): string {
  return EFFORT_LABELS[id] ?? (id ? id[0]!.toUpperCase() + id.slice(1) : id);
}

export interface SnapshotThinkingOptionLike {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly isDefault?: boolean;
}

export interface SnapshotModelLike {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly isDefault?: boolean;
  readonly defaultThinkingOptionId?: string;
  readonly thinkingOptions?: readonly SnapshotThinkingOptionLike[];
  readonly metadata?: ModelMetadata;
}

export const ProviderModeSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
});
export type ProviderMode = z.output<typeof ProviderModeSchema>;

export interface SnapshotModeLike {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

export interface SnapshotEntryLike {
  readonly provider: string;
  readonly status?: string;
  readonly enabled?: boolean;
  readonly fetchedAt?: string | null;
  readonly error?: string | null;
  readonly models?: readonly SnapshotModelLike[];
  readonly modes?: readonly SnapshotModeLike[];
  readonly defaultModeId?: string | null;
}

export interface ProviderSnapshotLike {
  readonly entries?: readonly SnapshotEntryLike[];
}

export const MODEL_DIFF_FIELDS = ["label", "description", "isDefault", "thinkingOptions", "metadata"] as const;
export type ModelDiffField = (typeof MODEL_DIFF_FIELDS)[number];

export const MODEL_CHANGE_KINDS = ["added", "changed", "unchanged", "removed"] as const;
export type ModelChangeKind = (typeof MODEL_CHANGE_KINDS)[number];

/** One model as it will appear in Paseo after a sync/refresh, or as it stood before removal. */
export const PreviewModelSchema = z.object({
  change: z.enum(MODEL_CHANGE_KINDS),
  model: PaseoModelSchema,
  // Present only when `change === "changed"`.
  fields: z.array(z.enum(MODEL_DIFF_FIELDS)).optional(),
});
export type PreviewModel = z.output<typeof PreviewModelSchema>;

export const DiffCountsSchema = z.object({
  added: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
});
export type DiffCounts = z.output<typeof DiffCountsSchema>;

export function countPreviewModels(models: readonly Pick<PreviewModel, "change">[]): DiffCounts {
  let added = 0;
  let changed = 0;
  let removed = 0;
  let unchanged = 0;
  for (const item of models) {
    switch (item.change) {
      case "added":
        added += 1;
        break;
      case "changed":
        changed += 1;
        break;
      case "removed":
        removed += 1;
        break;
      case "unchanged":
        unchanged += 1;
        break;
    }
  }
  return { added, changed, removed, unchanged };
}

export function hasPreviewChanges(result: {
  readonly counts: DiffCounts;
  readonly reordered?: boolean;
  readonly clearsAdditionalModels?: boolean;
}): boolean {
  return (
    result.counts.added > 0 ||
    result.counts.changed > 0 ||
    result.counts.removed > 0 ||
    Boolean(result.reordered) ||
    Boolean(result.clearsAdditionalModels)
  );
}

export function formatZodIssues(
  issues: readonly z.core.$ZodIssue[],
  rootLabel = "<root>",
  maxIssues?: number,
): string {
  const slice = maxIssues === undefined ? issues : issues.slice(0, maxIssues);
  return slice
    .map((issue) => `${issue.path.length === 0 ? rootLabel : issue.path.map(String).join(".")}: ${issue.message}`)
    .join("; ");
}

export type ParsedModelList =
  | { state: "unset" }
  | { state: "configured"; models: PaseoModel[] }
  | { state: "invalid"; error: string };

export function parsePaseoModelList(raw: unknown, maxIssues?: number): ParsedModelList {
  if (raw === undefined) return { state: "unset" };
  const parsed = z.array(PaseoModelSchema).safeParse(raw);
  if (parsed.success) {
    return { state: "configured", models: parsed.data };
  }
  return { state: "invalid", error: formatZodIssues(parsed.error.issues, "<root>", maxIssues) };
}

export function findSnapshotEntry(
  snapshot: ProviderSnapshotLike | undefined,
  provider: string,
): SnapshotEntryLike | undefined {
  return snapshot?.entries?.find((item) => item.provider === provider);
}

/**
 * Normalizes a Paseo `providers.snapshot()` entry into deduplicated `PaseoModel[]` so server-side
 * refresh diffs and client-side catalog views share identical model projection semantics.
 */
export function normalizeSnapshotModels(
  snapshot: ProviderSnapshotLike | undefined,
  provider: string,
): PaseoModel[] {
  const entry = findSnapshotEntry(snapshot, provider);
  if (!entry?.models || entry.models.length === 0) return [];

  const seen = new Set<string>();
  const result: PaseoModel[] = [];
  for (const raw of entry.models) {
    if (!raw.id || !raw.label || seen.has(raw.id)) continue;
    seen.add(raw.id);

    let thinkingOptions: PaseoThinkingOption[] | undefined;
    if (raw.thinkingOptions && raw.thinkingOptions.length > 0) {
      thinkingOptions = raw.thinkingOptions.map((option) => ({
        id: option.id,
        label: option.label,
        ...(option.description !== undefined ? { description: option.description } : {}),
        ...(option.isDefault !== undefined
          ? { isDefault: option.isDefault }
          : raw.defaultThinkingOptionId === option.id
            ? { isDefault: true }
            : {}),
      }));
    }
    const metadata = ModelMetadataSchema.safeParse(raw.metadata);

    result.push({
      id: raw.id,
      label: raw.label,
      ...(raw.description !== undefined ? { description: raw.description } : {}),
      ...(raw.isDefault !== undefined ? { isDefault: raw.isDefault } : {}),
      ...(thinkingOptions ? { thinkingOptions } : {}),
      ...(metadata.success ? { metadata: metadata.data } : {}),
    });
  }
  return result;
}

export function normalizeSnapshotModes(
  snapshot: ProviderSnapshotLike | undefined,
  provider: string,
): ProviderMode[] {
  const entry = findSnapshotEntry(snapshot, provider);
  if (!entry?.modes || entry.modes.length === 0) return [];

  const seen = new Set<string>();
  const result: ProviderMode[] = [];
  for (const raw of entry.modes) {
    if (!raw.id || !raw.label || seen.has(raw.id)) continue;
    seen.add(raw.id);
    result.push({
      id: raw.id,
      label: raw.label,
      ...(raw.description !== undefined ? { description: raw.description } : {}),
    });
  }
  return result;
}

/**
 * Matches Paseo's effective catalog merge: `additional` overrides entries with matching IDs in
 * `base`, appends new IDs in order, and when any additional entry sets `isDefault: true`, clears
 * `isDefault` from every entry outside `additional`'s defaults.
 */
export function mergeCatalogModels(
  base: readonly PaseoModel[],
  additional: readonly PaseoModel[],
): PaseoModel[] {
  const merged = new Map<string, PaseoModel>();
  for (const model of base) {
    merged.set(model.id, model);
  }
  const overlayDefaults = new Set(additional.filter((model) => model.isDefault === true).map((model) => model.id));
  for (const model of additional) {
    const existing = merged.get(model.id);
    merged.set(model.id, existing ? { ...existing, ...model } : model);
  }
  if (overlayDefaults.size === 0) {
    return [...merged.values()];
  }
  return [...merged.values()].map((model) =>
    overlayDefaults.has(model.id)
      ? { ...model, isDefault: true }
      : model.isDefault
        ? { ...model, isDefault: false }
        : model,
  );
}
