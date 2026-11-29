import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { effortLabel, type ModelSourceResult, type PaseoModel, type PaseoThinkingOption } from "../../shared/model";

// Only model metadata is validated; credential fields never enter model entries or errors.
const ClaudeSettingsSchema = z.object({
  model: z.string().optional(),
  effortLevel: z.string().optional(),
  env: z.record(z.string(), z.unknown()).optional(),
  modelPicker: z.object({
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
  const defaultEffort = effortLevel !== undefined && levels.includes(effortLevel)
    ? effortLevel
    : levels.includes("high") ? "high" : undefined;
  return levels.map((id) => ({
    id,
    label: effortLabel(id),
    ...(id === defaultEffort ? { isDefault: true } : {}),
  }));
}

export function parseClaudeModels(settings: unknown): PaseoModel[] {
  const parsed = ClaudeSettingsSchema.safeParse(settings);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) =>
      `${issue.path.join(".") || "settings"}: ${issue.message}`,
    ).join("; ");
    throw new Error(`Invalid Claude settings: ${issues}`);
  }

  const { model, effortLevel, env, modelPicker } = parsed.data;
  const defaultModel = model?.trim();
  const capabilities = typeof env?.CLAUDE_CODE_MODEL_CAPABILITIES === "string"
    ? env.CLAUDE_CODE_MODEL_CAPABILITIES
    : undefined;
  const candidates: { model: string; label?: string; description?: string }[] = [
    ...(modelPicker?.options ?? []),
    ...(model !== undefined ? [{ model }] : []),
  ];
  for (const key of MODEL_ENV_KEYS) {
    const value = env?.[key];
    if (typeof value === "string") candidates.push({ model: value });
  }

  const seen = new Set<string>();
  const models: PaseoModel[] = [];
  for (const candidate of candidates) {
    const id = candidate.model.trim();
    if (id === "" || seen.has(id)) continue;
    seen.add(id);
    const thinkingOptions = claudeThinkingOptions(parseClaudeCapabilities(capabilities, id), effortLevel);
    models.push({
      id,
      label: candidate.label ?? id,
      ...(candidate.description !== undefined ? { description: candidate.description } : {}),
      ...(id === defaultModel ? { isDefault: true } : {}),
      ...(thinkingOptions !== undefined ? { thinkingOptions } : {}),
    });
  }
  return models;
}

export async function readClaudeSource(configDir: string): Promise<ModelSourceResult> {
  const path = join(configDir, "settings.json");
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch (error) {
    const code = error instanceof Error && "code" in error && typeof error.code === "string"
      ? error.code
      : "读取失败";
    return { ok: false, error: `无法读取 ${path} (${code})` };
  }

  let settings: unknown;
  try {
    settings = JSON.parse(content);
  } catch {
    // JSON parse errors can quote credentials from the source file.
    return { ok: false, error: `${path}: 无效 JSON` };
  }

  try {
    return { ok: true, models: parseClaudeModels(settings), sources: [path] };
  } catch (error) {
    return { ok: false, error: `${path}: ${error instanceof Error ? error.message : "结构无效"}` };
  }
}
