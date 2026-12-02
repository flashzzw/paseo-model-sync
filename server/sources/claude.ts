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

const CLAUDE_TIERS = new Set(["opus", "sonnet", "haiku", "fable"]);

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
  const replaceBuiltInOptions = modelPicker?.replaceBuiltInOptions === true;
  const capabilities = typeof env?.CLAUDE_CODE_MODEL_CAPABILITIES === "string"
    ? env.CLAUDE_CODE_MODEL_CAPABILITIES
    : undefined;
  const candidates = [...(modelPicker?.options ?? [])];
  const tierModel = (id: string): string => {
    if (!CLAUDE_TIERS.has(id)) return id;
    const value = env?.[`ANTHROPIC_DEFAULT_${id.toUpperCase()}_MODEL`];
    return typeof value === "string" && value.trim() ? value.trim() : id;
  };
  let defaultTier: (typeof candidates)[number] | undefined;
  if (replaceBuiltInOptions) {
    // Keep the explicit default ID and reuse the matching tier's picker metadata and position.
    if (defaultModel && !candidates.some(c => c.model.trim() === defaultModel)) {
      defaultTier = candidates.find(c => tierModel(c.model.trim()) === defaultModel);
      if (!defaultTier) candidates.push({ model: defaultModel });
    }
  } else {
    if (defaultModel) candidates.push({ model: defaultModel });
    for (const key of MODEL_ENV_KEYS) {
      const value = env?.[key];
      if (typeof value === "string") candidates.push({ model: value });
    }
  }

  const seen = new Set<string>();
  const models = new Map<string, PaseoModel>();
  for (const candidate of candidates) {
    const selector = candidate.model.trim();
    if (selector === "" || seen.has(selector)) continue;
    seen.add(selector);
    const id = defaultModel && candidate === defaultTier ? defaultModel : selector;
    const routed = tierModel(id);
    const key = replaceBuiltInOptions ? routed : id;
    const isDefault = id === defaultModel;
    if (models.has(key) && !isDefault) continue;
    const description = describeClaudeModel(id, routed, candidate.description);
    const fixedEffort = /:(low|medium|high|xhigh|max)$/.exec(routed);
    const capabilityId = fixedEffort ? routed.slice(0, fixedEffort.index) : routed;
    const thinkingOptions = claudeThinkingOptions(parseClaudeCapabilities(capabilities, capabilityId), fixedEffort?.[1] ?? effortLevel);
    // A later default takes the place of the first option for the same route.
    models.set(key, {
      id,
      label: candidate.label?.trim() ? candidate.label : id,
      ...(description !== undefined ? { description } : {}),
      ...(isDefault ? { isDefault: true } : {}),
      ...(thinkingOptions !== undefined ? { thinkingOptions } : {}),
    });
  }
  return [...models.values()];
}

/** Include the route so tiers with the same label can be distinguished. */
function describeClaudeModel(id: string, routed: string, description?: string): string | undefined {
  if (id === routed) return description;
  const routedNote = `→ ${routed}`;
  return description?.trim() ? `${description} · ${routedNote}` : routedNote;
}

export function readClaudeSource(configDir: string): Promise<ModelSourceResult> {
  return readClaudeSettingsFile(join(configDir, "settings.json"));
}

export async function readClaudeSettingsFile(path: string): Promise<ModelSourceResult> {
  const json = await readSafeJsonFile(path);
  if (!json.ok) return json;

  try {
    return { ok: true, models: parseClaudeModels(json.data), sources: [path] };
  } catch (error) {
    return { ok: false, error: `${path}：${error instanceof Error ? error.message : "结构无效"}` };
  }
}
