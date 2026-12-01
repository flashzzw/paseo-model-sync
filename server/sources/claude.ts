import { join } from "node:path";
import { z } from "zod";
import { effortLabel, type ModelSourceResult, type PaseoModel, type PaseoThinkingOption } from "../../shared/model";
import { formatZodIssues, readSafeJsonFile } from "../errors";

// Only model metadata is validated; credential fields never enter model entries or errors.
const ClaudeSettingsSchema = z.object({
  model: z.string().optional(),
  effortLevel: z.string().optional(),
  env: z.record(z.string(), z.unknown()).optional(),
  modelPicker: z.object({
    replaceBuiltInOptions: z.boolean().optional(),
    options: z.array(z.object({
      model: z.string().min(1),
      label: z.string().optional(),
      description: z.string().optional(),
    })).optional(),
  }).optional(),
});

const MODEL_ENV_KEYS = [
  "ANTHROPIC_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
] as const;

/** Claude Code applies matching entries in order, including unscoped global entries. */
export function parseClaudeCapabilities(value: string | undefined, modelId: string): Map<string, boolean> {
  const capabilities = new Map<string, boolean>();
  if (value === undefined) return capabilities;
  const id = modelId.replace(/\[1m\]/gi, "");
  for (const entry of value.split(";")) {
    const equals = entry.indexOf("=");
    if (equals !== -1) {
      const key = entry.slice(0, equals).trim();
      if (key === "") continue;
      if (!(key.endsWith("*") ? id.startsWith(key.slice(0, -1)) : id === key)) continue;
    }
    for (const raw of (equals === -1 ? entry : entry.slice(equals + 1)).split(",")) {
      const capability = raw.trim();
      const enabled = !capability.startsWith("-");
      const name = enabled ? capability : capability.slice(1);
      if (name !== "") capabilities.set(name, enabled);
    }
  }
  return capabilities;
}

export function claudeThinkingOptions(
  capabilities: Map<string, boolean>,
  effortLevel?: string,
): PaseoThinkingOption[] | undefined {
  if (capabilities.get("effort") !== true) return undefined;
  const levels = ["low", "medium", "high"];
  if (capabilities.get("xhigh_effort") === true) levels.push("xhigh");
  if (capabilities.get("max_effort") === true) levels.push("max");
  const defaultEffort = effortLevel !== undefined && levels.includes(effortLevel) ? effortLevel : "high";
  return levels.map((id) => ({
    id,
    label: effortLabel(id),
    ...(id === defaultEffort ? { isDefault: true } : {}),
  }));
}

export function parseClaudeModels(settings: unknown): PaseoModel[] {
  const parsed = ClaudeSettingsSchema.safeParse(settings);
  if (!parsed.success) {
    throw new Error(`Claude 配置结构无效：${formatZodIssues(parsed.error.issues, "settings")}`);
  }

  const { model, effortLevel, env, modelPicker } = parsed.data;
  const defaultModel = model?.trim();
  const capabilities = typeof env?.CLAUDE_CODE_MODEL_CAPABILITIES === "string"
    ? env.CLAUDE_CODE_MODEL_CAPABILITIES
    : undefined;
  const candidates = [...(modelPicker?.options ?? [])];
  const tierModel = (id: string): string => {
    if (!["opus", "sonnet", "haiku", "fable"].includes(id)) return id;
    const value = env?.[`ANTHROPIC_DEFAULT_${id.toUpperCase()}_MODEL`];
    return typeof value === "string" && value.trim() ? value.trim() : id;
  };
  let defaultId = defaultModel;
  if (modelPicker?.replaceBuiltInOptions) {
    // Magpie gives tiers their own selector IDs. A routed default can already be represented by a tier.
    if (defaultModel && !candidates.some(c => c.model.trim() === defaultModel)) {
      const tier = candidates.find(c => tierModel(c.model.trim()) === defaultModel);
      if (tier) defaultId = tier.model.trim();
      else candidates.push({ model: defaultModel });
    }
  } else {
    if (defaultModel) candidates.push({ model: defaultModel });
    for (const key of MODEL_ENV_KEYS) {
      const value = env?.[key];
      if (typeof value === "string") candidates.push({ model: value });
    }
  }

  const seen = new Set<string>();
  const models: PaseoModel[] = [];
  for (const candidate of candidates) {
    const id = candidate.model.trim();
    if (id === "" || seen.has(id)) continue;
    seen.add(id);
    const routed = tierModel(id);
    const description = describeClaudeModel(candidate, routed);
    const fixedEffort = /:(low|medium|high|xhigh|max)$/.exec(routed);
    const capabilityId = fixedEffort ? routed.slice(0, fixedEffort.index) : routed;
    const thinkingOptions = claudeThinkingOptions(parseClaudeCapabilities(capabilities, capabilityId), fixedEffort?.[1] ?? effortLevel);
    models.push({
      id,
      label: candidate.label?.trim() ? candidate.label : id,
      ...(description !== undefined ? { description } : {}),
      ...(id === defaultId ? { isDefault: true } : {}),
      ...(thinkingOptions !== undefined ? { thinkingOptions } : {}),
    });
  }
  return models;
}

const CLAUDE_TIERS = new Set(["opus", "sonnet", "haiku", "fable"]);

/**
 * Picker entries named after a tier (`opus`, `sonnet`, ...) are selectors, not model IDs. Magpie
 * routes them through `ANTHROPIC_DEFAULT_<TIER>_MODEL`, so several entries can share one label
 * while pointing at the same back end. Keep the picker description and name the routed model so
 * the Paseo picker and the preview can tell the entries apart.
 */
function describeClaudeModel(
  candidate: { model: string; label?: string; description?: string },
  routed: string,
): string | undefined {
  const routedNote =
    CLAUDE_TIERS.has(candidate.model.trim()) && routed !== candidate.model.trim()
      ? `→ ${routed}`
      : undefined;
  if (routedNote === undefined) return candidate.description;
  const base = candidate.description?.trim();
  if (base === undefined || base === "") {
    return routedNote;
  }
  return `${candidate.description} · ${routedNote}`;
}

export async function readClaudeSource(configDir: string): Promise<ModelSourceResult> {
  const path = join(configDir, "settings.json");
  const json = await readSafeJsonFile(path);
  if (!json.ok) return json;

  try {
    return { ok: true, models: parseClaudeModels(json.data), sources: [path] };
  } catch (error) {
    return { ok: false, error: `${path}：${error instanceof Error ? error.message : "结构无效"}` };
  }
}
