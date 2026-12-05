import { extname, join } from "node:path";
import { z } from "zod";
import { diag } from "../../shared/diagnostics";
import { formatZodIssues, type PaseoModel, type PaseoThinkingOption } from "../../shared/model";
import { diagnosticError } from "../errors";
import { effortLabel, readSafeJsonFile, validateAbsolutePath, type ModelSourceResult } from "./io";
import { executableName, launchCommand, launchEnv, processEnv, type SourceFormatAdapter } from "./types";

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

/** Include the route so tiers with the same label can be distinguished. */
function describeClaudeModel(id: string, routed: string, description?: string): string | undefined {
  if (id === routed) return description;
  const routedNote = `→ ${routed}`;
  return description?.trim() ? `${description} · ${routedNote}` : routedNote;
}

export function parseClaudeModels(settings: unknown): PaseoModel[] {
  const parsed = ClaudeSettingsSchema.safeParse(settings);
  if (!parsed.success) {
    throw diagnosticError("invalid_source_schema", {
      format: "claude-settings",
      detail: formatZodIssues(parsed.error.issues, "settings"),
    });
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
    if (defaultModel && !candidates.some((c) => c.model.trim() === defaultModel)) {
      defaultTier = candidates.find((c) => tierModel(c.model.trim()) === defaultModel);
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
    const thinkingOptions = claudeThinkingOptions(
      parseClaudeCapabilities(capabilities, capabilityId),
      fixedEffort?.[1] ?? effortLevel,
    );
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

export async function readClaudeSettingsFile(path: string): Promise<ModelSourceResult> {
  const json = await readSafeJsonFile(path);
  if (!json.ok) return { ok: false, error: json.error };

  try {
    return { ok: true, models: parseClaudeModels(json.data), sources: [path] };
  } catch (error) {
    if (error instanceof Error && "diagnostic" in error) {
      const base = (error as { diagnostic: ReturnType<typeof diag> }).diagnostic;
      return { ok: false, error: diag(base.code, { ...base.params, path }) };
    }
    return {
      ok: false,
      error: diag("invalid_source_schema", { format: "claude-settings", path, detail: "invalid schema" }),
    };
  }
}

function hasClaudeSourceOverrideArgs(args: readonly string[]): boolean {
  return args.some((arg) => /^--(settings|setting-sources)(=|$)/.test(arg));
}

export const claudeSourceAdapter: SourceFormatAdapter = {
  descriptor: {
    id: "claude-settings",
    extensions: [".json"],
    hasDefaultPath: true,
    supportsOverride: true,
    placeholderPosix: "~/.claude/settings.json",
    placeholderWin32: "C:\\Users\\you\\.claude\\settings.json",
  },
  autoBindBaseProviders: ["claude"],
  locate({ home, platform, env, chain, overridePath }) {
    if (overridePath !== undefined) {
      const path = validateAbsolutePath(overridePath, home, platform);
      if (!path) {
        return { origin: "unresolved", key: "claude-settings:unresolved:path", error: diag("source_path_not_absolute") };
      }
      if (extname(path).toLowerCase() !== ".json") {
        return {
          origin: "unresolved",
          key: `claude-settings:unresolved:ext:${path}`,
          error: diag("source_path_invalid_format", { format: "claude-settings", expected: ".json" }),
        };
      }
      return {
        origin: "override",
        key: JSON.stringify(["claude-settings", "override", path]),
        paths: async () => [path],
        read: () => readClaudeSettingsFile(path),
      };
    }

    const command = launchCommand(chain);
    if (hasClaudeSourceOverrideArgs(command.argv.slice(1))) {
      return {
        origin: "unresolved",
        key: "claude-settings:unresolved:args",
        error: diag("source_args_override"),
      };
    }

    const providerDir = launchEnv(chain, "CLAUDE_CONFIG_DIR", platform);
    const configuredDir = providerDir ?? processEnv(env, "CLAUDE_CONFIG_DIR", platform);
    if (providerDir === undefined && command.defined && executableName(command.argv) !== "claude") {
      return {
        origin: "unresolved",
        key: "claude-settings:unresolved:command",
        error: diag("source_custom_command", { variable: "CLAUDE_CONFIG_DIR" }),
      };
    }

    const directory = configuredDir ? validateAbsolutePath(configuredDir, home, platform) : join(home, ".claude");
    if (!directory) {
      return {
        origin: "unresolved",
        key: "claude-settings:unresolved:env",
        error: diag("source_env_not_absolute", { variable: "CLAUDE_CONFIG_DIR" }),
      };
    }

    const origin = providerDir ? "provider" : configuredDir ? "daemon" : "default";
    const filePath = join(directory, "settings.json");
    return {
      origin,
      key: JSON.stringify(["claude-settings", origin, filePath]),
      paths: async () => [filePath],
      read: () => readClaudeSettingsFile(filePath),
    };
  },
};
