import { z } from "zod";

export const PaseoThinkingOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  isDefault: z.boolean().optional(),
});

export const PaseoModelSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  isDefault: z.boolean().optional(),
  thinkingOptions: z.array(PaseoThinkingOptionSchema).optional(),
});

export type PaseoModel = z.output<typeof PaseoModelSchema>;
export type PaseoThinkingOption = z.output<typeof PaseoThinkingOptionSchema>;

export type ModelSourceResult =
  | { ok: true; models: PaseoModel[]; sources: string[] }
  | { ok: false; error: string };

export function effortLabel(id: string): string {
  return id === "xhigh" ? "Extra High" : id.charAt(0).toUpperCase() + id.slice(1);
}
