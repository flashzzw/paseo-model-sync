import { extname, join } from "node:path";
import { z } from "zod";
import { diag, type Diagnostic } from "../../shared/diagnostics";
import { formatZodIssues, type PaseoModel, type PaseoThinkingOption } from "../../shared/model";
import { diagnosticError } from "../errors";
import {
  effortLabel,
  isRecord,
  PI_EFFORT_ORDER,
  readSafeJsonFile,
  validateAbsolutePath,
  type ModelSourceResult,
} from "./io";
import { executableName, launchCommand, launchEnv, processEnv, type SourceFormatAdapter } from "./types";

// Only model catalog fields are read; apiKey / headers / baseUrl are intentionally ignored.
const PiModelEntrySchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  reasoning: z.boolean().optional(),
  thinkingLevelMap: z.record(z.string(), z.string().nullable()).optional(),
}).passthrough();

const PiProviderSchema = z.object({
  name: z.string().optional(),
  models: z.array(PiModelEntrySchema).optional(),
}).passthrough();

const PiModelsFileSchema = z.object({
  providers: z.record(z.string(), PiProviderSchema).optional(),
}).passthrough();

const PiSettingsSchema = z.object({
  defaultProvider: z.string().optional(),
  defaultModel: z.string().optional(),
  defaultThinkingLevel: z.string().optional(),
  modelThinkingLevels: z.record(z.string(), z.string()).optional(),
}).passthrough();

const PI_BASE_LEVELS = ["off", "minimal", "low", "medium", "high"] as const;

function piThinkingOptions(
  reasoning: boolean | undefined,
  thinkingLevelMap: Record<string, string | null> | undefined,
  preferredDefault: string | undefined,
): PaseoThinkingOption[] | undefined {
  if (reasoning !== true) return undefined;

  let levels: string[];
  if (thinkingLevelMap) {
    const enabled = new Set<string>(PI_BASE_LEVELS);
    for (const [level, mapped] of Object.entries(thinkingLevelMap)) {
      if (mapped === null) {
        enabled.delete(level);
      } else {
        enabled.add(level);
      }
    }
    levels = [
      ...PI_EFFORT_ORDER.filter((level) => enabled.has(level)),
      ...[...enabled].filter((level) => !(PI_EFFORT_ORDER as readonly string[]).includes(level)),
    ];
  } else {
    levels = [...PI_BASE_LEVELS];
  }

  if (levels.length === 0) return undefined;
  const defaultLevel = preferredDefault && levels.includes(preferredDefault)
    ? preferredDefault
    : levels.includes("medium")
      ? "medium"
      : levels[0]!;

  return levels.map((id) => ({
    id,
    label: effortLabel(id),
    ...(id === defaultLevel ? { isDefault: true } : {}),
  }));
}

export function parsePiModels(modelsRaw: unknown, settingsRaw?: unknown): PaseoModel[] {
  if (!isRecord(modelsRaw)) {
    throw diagnosticError("invalid_source_schema", { format: "pi", detail: "models: expected object" });
  }
  const parsedModels = PiModelsFileSchema.safeParse(modelsRaw);
  if (!parsedModels.success) {
    throw diagnosticError("invalid_source_schema", {
      format: "pi",
      detail: formatZodIssues(parsedModels.error.issues, "models"),
    });
  }

  let defaultModelId: string | undefined;
  let defaultThinkingLevel: string | undefined;
  let modelThinkingLevels: Record<string, string> | undefined;

  if (settingsRaw !== undefined) {
    const parsedSettings = PiSettingsSchema.safeParse(settingsRaw);
    if (!parsedSettings.success) {
      throw diagnosticError("invalid_source_schema", {
        format: "pi",
        detail: formatZodIssues(parsedSettings.error.issues, "settings"),
      });
    }
    const { defaultProvider, defaultModel } = parsedSettings.data;
    if (defaultModel?.trim()) {
      const trimmedModel = defaultModel.trim();
      const trimmedProvider = defaultProvider?.trim();
      defaultModelId = trimmedProvider && !trimmedModel.startsWith(`${trimmedProvider}/`)
        ? `${trimmedProvider}/${trimmedModel}`
        : trimmedModel;
    }
    defaultThinkingLevel = parsedSettings.data.defaultThinkingLevel?.trim() || undefined;
    modelThinkingLevels = parsedSettings.data.modelThinkingLevels;
  }

  const models = new Map<string, PaseoModel>();
  for (const [providerId, provider] of Object.entries(parsedModels.data.providers ?? {})) {
    const providerLabel = provider.name?.trim() || providerId;
    for (const entry of provider.models ?? []) {
      const rawId = entry.id.trim();
      if (!rawId) continue;
      const fullId = rawId.startsWith(`${providerId}/`) ? rawId : `${providerId}/${rawId}`;
      if (models.has(fullId)) continue;
      const preferredLevel = modelThinkingLevels?.[fullId] ?? defaultThinkingLevel;
      const thinkingOptions = piThinkingOptions(entry.reasoning, entry.thinkingLevelMap, preferredLevel);
      models.set(fullId, {
        id: fullId,
        label: entry.name?.trim() || rawId,
        description: providerLabel,
        ...(defaultModelId === fullId ? { isDefault: true } : {}),
        ...(thinkingOptions ? { thinkingOptions } : {}),
      });
    }
  }

  return [...models.values()];
}

export async function readPiSource(modelsPath: string, settingsPath?: string): Promise<ModelSourceResult> {
  const modelsJson = await readSafeJsonFile(modelsPath, { jsonc: true });
  if (!modelsJson.ok) return { ok: false, error: modelsJson.error };

  let settingsData: unknown;
  const sources = [modelsPath];
  if (settingsPath) {
    const settingsJson = await readSafeJsonFile(settingsPath, { jsonc: true });
    if (settingsJson.ok) {
      settingsData = settingsJson.data;
      sources.push(settingsPath);
    } else if (!settingsJson.missing) {
      return { ok: false, error: settingsJson.error };
    }
  }

  try {
    return { ok: true, models: parsePiModels(modelsJson.data, settingsData), sources };
  } catch (error) {
    if (error instanceof Error && "diagnostic" in error) {
      const base = (error as { diagnostic: Diagnostic }).diagnostic;
      return { ok: false, error: diag(base.code, { ...base.params, path: modelsPath }) };
    }
    return {
      ok: false,
      error: diag("invalid_source_schema", { format: "pi", path: modelsPath, detail: "invalid schema" }),
    };
  }
}

export const piSourceAdapter: SourceFormatAdapter = {
  descriptor: {
    id: "pi",
    extensions: [".json", ".jsonc"],
    hasDefaultPath: true,
    supportsOverride: true,
    placeholderPosix: "~/.pi/agent/models.json",
    placeholderWin32: "C:\\Users\\you\\.pi\\agent\\models.json",
  },
  autoBindBaseProviders: ["pi"],
  locate({ home, platform, env, chain, overridePath }) {
    if (overridePath !== undefined) {
      const path = validateAbsolutePath(overridePath, home, platform);
      if (!path) {
        return { origin: "unresolved", key: "pi:unresolved:path", error: diag("source_path_not_absolute") };
      }
      const ext = extname(path).toLowerCase();
      if (ext !== ".json" && ext !== ".jsonc") {
        return {
          origin: "unresolved",
          key: `pi:unresolved:ext:${path}`,
          error: diag("source_path_invalid_format", { format: "pi", expected: ".json / .jsonc" }),
        };
      }
      return {
        origin: "override",
        key: JSON.stringify(["pi", "override", path]),
        paths: async () => [path],
        read: () => readPiSource(path),
      };
    }

    const providerDir = launchEnv(chain, "PI_CODING_AGENT_DIR", platform);
    const configuredDir = providerDir ?? processEnv(env, "PI_CODING_AGENT_DIR", platform);
    const command = launchCommand(chain);
    if (providerDir === undefined && command.defined && executableName(command.argv) !== "pi") {
      return {
        origin: "unresolved",
        key: "pi:unresolved:command",
        error: diag("source_custom_command", { variable: "PI_CODING_AGENT_DIR" }),
      };
    }

    const directory = configuredDir ? validateAbsolutePath(configuredDir, home, platform) : join(home, ".pi", "agent");
    if (!directory) {
      return {
        origin: "unresolved",
        key: "pi:unresolved:env",
        error: diag("source_env_not_absolute", { variable: "PI_CODING_AGENT_DIR" }),
      };
    }

    const origin = providerDir ? "provider" : configuredDir ? "daemon" : "default";
    const modelsPath = join(directory, "models.json");
    const settingsPath = join(directory, "settings.json");
    return {
      origin,
      key: JSON.stringify(["pi", origin, directory]),
      paths: async () => [modelsPath, settingsPath],
      read: () => readPiSource(modelsPath, settingsPath),
    };
  },
};
