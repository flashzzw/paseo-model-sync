import { z } from "zod";

export const PaseoThinkingOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  isDefault: z.boolean().optional(),
});

export const PaseoModelSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
  isDefault: z.boolean().optional(),
  thinkingOptions: z.array(PaseoThinkingOptionSchema).optional(),
});

export type PaseoModel = z.output<typeof PaseoModelSchema>;
export type PaseoThinkingOption = z.output<typeof PaseoThinkingOptionSchema>;

export const MODEL_DIFF_FIELDS = ["label", "description", "isDefault", "thinkingOptions"] as const;
export type ModelDiffField = (typeof MODEL_DIFF_FIELDS)[number];

export const DiffCountsSchema = z.object({
  added: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  kept: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
});
export type DiffCounts = z.output<typeof DiffCountsSchema>;

export function diffCounts(diff: {
  added: readonly unknown[];
  changed: readonly unknown[];
  removed: readonly unknown[];
  kept: readonly unknown[];
  unchanged: readonly unknown[];
}): DiffCounts {
  return {
    added: diff.added.length,
    changed: diff.changed.length,
    removed: diff.removed.length,
    kept: diff.kept.length,
    unchanged: diff.unchanged.length,
  };
}

export type ModelSourceResult =
  | { ok: true; models: PaseoModel[]; sources: string[] }
  | { ok: false; error: string };

export function effortLabel(id: string): string {
  return id === "xhigh" ? "Extra High" : id.charAt(0).toUpperCase() + id.slice(1);
}
