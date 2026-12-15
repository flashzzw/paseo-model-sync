import { z } from "zod";
import {
  effortLabel,
  ModelMetadataSchema,
  PaseoModelSchema,
  type ModelMetadata,
  type PaseoModel,
  type PaseoThinkingOption,
} from "./model";

export const MODELS_DEV_API_URL = "https://models.dev/api.json";

export const ModelsDevProviderOptionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  modelCount: z.number().int().nonnegative(),
});
export type ModelsDevProviderOption = z.output<typeof ModelsDevProviderOptionSchema>;

export const ModelsDevModelSummarySchema = z.object({
  providerId: z.string().min(1),
  providerName: z.string().min(1),
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  family: z.string().optional(),
  reasoning: z.boolean(),
  effortValues: z.array(z.string()).optional(),
  contextLimit: z.number().int().positive().optional(),
  inputLimit: z.number().int().positive().optional(),
  outputLimit: z.number().int().positive().optional(),
  costInput: z.number().nonnegative().optional(),
  costOutput: z.number().nonnegative().optional(),
  modalitiesInput: z.array(z.string()).optional(),
  modalitiesOutput: z.array(z.string()).optional(),
  toolCall: z.boolean().optional(),
  attachment: z.boolean().optional(),
  releaseDate: z.string().optional(),
  status: z.string().optional(),
  suggestedModel: PaseoModelSchema,
});
export type ModelsDevModelSummary = z.output<typeof ModelsDevModelSummarySchema>;

export const PRIORITY_MODELS_DEV_PROVIDERS = [
  "openai",
  "anthropic",
  "google",
  "deepseek",
  "xai",
  "mistral",
  "zai",
  "moonshotai",
  "alibaba",
  "openrouter",
  "github-copilot",
] as const;

export function pickDefaultEffort(effortValues: readonly string[]): string | undefined {
  if (effortValues.length === 0) return undefined;
  if (effortValues.includes("medium")) return "medium";
  if (effortValues.includes("high")) return "high";
  const firstActive = effortValues.find((value) => value !== "none" && value !== "off");
  return firstActive ?? effortValues[0];
}

export function buildThinkingOptionsFromEfforts(
  effortValues: readonly string[],
  defaultEffort?: string,
): PaseoThinkingOption[] | undefined {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const raw of effortValues) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
  }
  if (unique.length === 0) return undefined;
  const resolvedDefault =
    defaultEffort && unique.includes(defaultEffort) ? defaultEffort : pickDefaultEffort(unique);
  return unique.map((effort) => ({
    id: effort,
    label: effortLabel(effort),
    ...(effort === resolvedDefault ? { isDefault: true } : {}),
  }));
}

/**
 * Maps a compact models.dev model record into a Paseo-compatible `PaseoModel` entry.
 */
export function buildSuggestedPaseoModel(entry: ModelMetadata & {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly effortValues?: readonly string[];
}): PaseoModel {
  const id = entry.id.trim();
  const label = entry.name?.trim() || id;
  const description = entry.description?.trim() || undefined;
  const thinkingOptions = entry.effortValues?.length
    ? buildThinkingOptionsFromEfforts(entry.effortValues)
    : undefined;
  const metadata = ModelMetadataSchema.parse(entry);
  return {
    id,
    label,
    ...(description ? { description } : {}),
    ...(thinkingOptions ? { thinkingOptions } : {}),
    ...(Object.values(metadata).some((value) => value !== undefined) ? { metadata } : {}),
  };
}

/**
 * Suggests a default `models.dev` provider filter based on the Paseo provider ID or base provider.
 */
export function suggestModelsDevProvider(
  providerId: string,
  baseProvider?: string,
): string | undefined {
  const lower = providerId.toLowerCase();
  const base = baseProvider?.toLowerCase();
  if (base === "codex" || lower === "codex" || lower.startsWith("codex-") || lower.includes("openai")) {
    return "openai";
  }
  if (base === "claude" || lower === "claude" || lower.startsWith("claude-") || lower.includes("anthropic")) {
    return "anthropic";
  }
  if (lower === "copilot" || lower.includes("copilot")) {
    return "github-copilot";
  }
  if (lower.includes("gemini") || lower.includes("google") || lower.includes("antigravity")) {
    return "google";
  }
  if (lower.includes("deepseek")) {
    return "deepseek";
  }
  return undefined;
}

export function formatTokenCount(tokens: number | undefined): string | undefined {
  if (tokens === undefined || !Number.isFinite(tokens) || tokens <= 0) return undefined;
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? millions : Number(millions.toFixed(2))}M`;
  }
  if (tokens >= 1_000) {
    const thousands = tokens / 1_000;
    return `${Number.isInteger(thousands) ? thousands : Number(thousands.toFixed(1))}K`;
  }
  return String(tokens);
}

export function formatCostPerMillion(
  input: number | undefined,
  output: number | undefined,
): string | undefined {
  if (input === undefined && output === undefined) return undefined;
  const fmt = (value: number) => (Number.isInteger(value) ? String(value) : String(Number(value.toFixed(3))));
  if (input !== undefined && output !== undefined) {
    return `$${fmt(input)} / $${fmt(output)}`;
  }
  if (input !== undefined) return `$${fmt(input)} in`;
  return `$${fmt(output!)} out`;
}
