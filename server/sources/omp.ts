import { extname, join } from "node:path";
import { z } from "zod";
import { diag, type Diagnostic } from "../../shared/diagnostics";
import { formatZodIssues, type PaseoModel, type PaseoThinkingOption } from "../../shared/model";
import { diagnosticError } from "../errors";
import {
  effortLabel,
  fileExists,
  isRecord,
  PI_EFFORT_ORDER,
  readSafeStructuredFile,
  validateAbsolutePath,
  type ModelSourceResult,
} from "./io";
import { executableName, launchCommand, launchEnv, processEnv, type SourceFormatAdapter } from "./types";

// Only model catalog fields are read; apiKey / headers / baseUrl are intentionally ignored.
const OmpModelEntrySchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  reasoning: z.boolean().optional(),
  compat: z.object({
    supportsReasoningEffort: z.boolean().optional(),
  }).passthrough().optional(),
}).passthrough();

const OmpProviderSchema = z.object({
  name: z.string().optional(),
  models: z.array(OmpModelEntrySchema).optional(),
}).passthrough();

const OmpModelsFileSchema = z.object({
  providers: z.record(z.string(), OmpProviderSchema).optional(),
}).passthrough();

const OmpConfigFileSchema = z.object({
  modelRoles: z.record(z.string(), z.unknown()).optional(),
  defaultThinkingLevel: z.string().optional(),
}).passthrough();

const OMP_EFFORT_LEVELS = ["auto", ...PI_EFFORT_ORDER] as const;

function parseDefaultRole(raw: unknown): { modelId: string; effort?: string } | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const match = /:([a-z]+)$/i.exec(trimmed);
  if (match && (OMP_EFFORT_LEVELS as readonly string[]).includes(match[1]!.toLowerCase())) {
    return {
      modelId: trimmed.slice(0, match.index),
      effort: match[1]!.toLowerCase(),
    };
  }
  return { modelId: trimmed };
}

function ompThinkingOptions(enabled: boolean, selectedEffort?: string): PaseoThinkingOption[] | undefined {
  if (!enabled) return undefined;
  const defaultLevel = selectedEffort && (OMP_EFFORT_LEVELS as readonly string[]).includes(selectedEffort)
    ? selectedEffort
    : "medium";
  return OMP_EFFORT_LEVELS.map((id) => ({
    id,
    label: effortLabel(id),
    ...(id === defaultLevel ? { isDefault: true } : {}),
  }));
}

export function parseOmpModels(modelsRaw: unknown, configRaw?: unknown): PaseoModel[] {
  if (!isRecord(modelsRaw)) {
    throw diagnosticError("invalid_source_schema", { format: "omp", detail: "models: expected object" });
  }
  const parsedModels = OmpModelsFileSchema.safeParse(modelsRaw);
  if (!parsedModels.success) {
    throw diagnosticError("invalid_source_schema", {
      format: "omp",
      detail: formatZodIssues(parsedModels.error.issues, "models"),
    });
  }

  let defaultRole: { modelId: string; effort?: string } | undefined;
  let fallbackThinkingLevel: string | undefined;
  if (configRaw !== undefined) {
    const parsedConfig = OmpConfigFileSchema.safeParse(configRaw);
    if (!parsedConfig.success) {
      throw diagnosticError("invalid_source_schema", {
        format: "omp",
        detail: formatZodIssues(parsedConfig.error.issues, "config"),
      });
    }
    defaultRole = parseDefaultRole(parsedConfig.data.modelRoles?.default);
    fallbackThinkingLevel = parsedConfig.data.defaultThinkingLevel?.trim().toLowerCase() || undefined;
  }

  const models = new Map<string, PaseoModel>();
  for (const [providerId, provider] of Object.entries(parsedModels.data.providers ?? {})) {
    const providerLabel = provider.name?.trim() || providerId;
    for (const entry of provider.models ?? []) {
      const rawId = entry.id.trim();
      if (!rawId) continue;
      const fullId = rawId.startsWith(`${providerId}/`) ? rawId : `${providerId}/${rawId}`;
      if (models.has(fullId)) continue;
      const isDefault = defaultRole?.modelId === fullId;
      const supportsReasoning = entry.reasoning === true || entry.compat?.supportsReasoningEffort === true;
      const thinkingOptions = ompThinkingOptions(
        supportsReasoning,
        isDefault ? (defaultRole?.effort ?? fallbackThinkingLevel) : fallbackThinkingLevel,
      );
      models.set(fullId, {
        id: fullId,
        label: entry.name?.trim() || rawId,
        description: providerLabel,
        ...(isDefault ? { isDefault: true } : {}),
        ...(thinkingOptions ? { thinkingOptions } : {}),
      });
    }
  }

  return [...models.values()];
}

async function resolveOmpDirFiles(dir: string): Promise<{
  modelsPath: string;
  configPath?: string;
  watchPaths: string[];
}> {
  const candidates = [join(dir, "models.yml"), join(dir, "models.yaml"), join(dir, "models.json")];
  let modelsPath: string | undefined;
  const modelWatchPaths: string[] = [];
  for (const candidate of candidates) {
    modelWatchPaths.push(candidate);
    if (await fileExists(candidate)) {
      modelsPath = candidate;
      break;
    }
  }

  const configCandidates = [join(dir, "config.yml"), join(dir, "config.yaml")];
  let configPath: string | undefined;
  for (const candidate of configCandidates) {
    if (await fileExists(candidate)) {
      configPath = candidate;
      break;
    }
  }

  return {
    modelsPath: modelsPath ?? candidates[0]!,
    configPath,
    watchPaths: [...modelWatchPaths, ...configCandidates],
  };
}

export async function readOmpSource(modelsPath: string, configPath?: string): Promise<ModelSourceResult> {
  const parsedModels = await readSafeStructuredFile(modelsPath);
  if (!parsedModels.ok) return { ok: false, error: parsedModels.error };

  let configData: unknown;
  const sources = [modelsPath];
  if (configPath) {
    const parsedConfig = await readSafeStructuredFile(configPath);
    if (parsedConfig.ok) {
      configData = parsedConfig.data;
      sources.push(configPath);
    } else if (!parsedConfig.missing) {
      return { ok: false, error: parsedConfig.error };
    }
  }

  try {
    return { ok: true, models: parseOmpModels(parsedModels.data, configData), sources };
  } catch (error) {
    if (error instanceof Error && "diagnostic" in error) {
      const base = (error as { diagnostic: Diagnostic }).diagnostic;
      return { ok: false, error: diag(base.code, { ...base.params, path: modelsPath }) };
    }
    return {
      ok: false,
      error: diag("invalid_source_schema", { format: "omp", path: modelsPath, detail: "invalid schema" }),
    };
  }
}

const VALID_OMP_EXTENSIONS = new Set([".yml", ".yaml", ".json", ".jsonc"]);

export const ompSourceAdapter: SourceFormatAdapter = {
  descriptor: {
    id: "omp",
    extensions: [".yml", ".yaml", ".json", ".jsonc"],
    hasDefaultPath: true,
    supportsOverride: true,
    placeholderPosix: "~/.omp/agent/models.yml",
    placeholderWin32: "C:\\Users\\you\\.omp\\agent\\models.yml",
  },
  autoBindBaseProviders: ["omp"],
  locate({ home, platform, env, chain, overridePath }) {
    if (overridePath !== undefined) {
      const path = validateAbsolutePath(overridePath, home, platform);
      if (!path) {
        return { origin: "unresolved", key: "omp:unresolved:path", error: diag("source_path_not_absolute") };
      }
      if (!VALID_OMP_EXTENSIONS.has(extname(path).toLowerCase())) {
        return {
          origin: "unresolved",
          key: `omp:unresolved:ext:${path}`,
          error: diag("source_path_invalid_format", { format: "omp", expected: ".yml / .yaml / .json / .jsonc" }),
        };
      }
      return {
        origin: "override",
        key: JSON.stringify(["omp", "override", path]),
        paths: async () => [path],
        read: () => readOmpSource(path),
      };
    }

    const providerAgentDir = launchEnv(chain, "PI_CODING_AGENT_DIR", platform);
    const providerConfigDir = launchEnv(chain, "PI_CONFIG_DIR", platform);
    const providerOmpProfile = launchEnv(chain, "OMP_PROFILE", platform);
    const providerPiProfile = launchEnv(chain, "PI_PROFILE", platform);
    const providerProfile = providerOmpProfile ?? providerPiProfile;
    const hasProviderHint = providerAgentDir !== undefined || providerConfigDir !== undefined || providerProfile !== undefined;

    const command = launchCommand(chain);
    if (!hasProviderHint && command.defined && executableName(command.argv) !== "omp") {
      return {
        origin: "unresolved",
        key: "omp:unresolved:command",
        error: diag("source_custom_command", { variable: "PI_CODING_AGENT_DIR" }),
      };
    }

    const configDirEnv = providerConfigDir ?? processEnv(env, "PI_CONFIG_DIR", platform);
    let rootDir = join(home, ".omp");
    if (configDirEnv !== undefined) {
      const resolvedRoot = validateAbsolutePath(configDirEnv, home, platform);
      if (!resolvedRoot) {
        return {
          origin: "unresolved",
          key: "omp:unresolved:config-dir-env",
          error: diag("source_env_not_absolute", { variable: "PI_CONFIG_DIR" }),
        };
      }
      rootDir = resolvedRoot;
    }

    const daemonOmpProfile = processEnv(env, "OMP_PROFILE", platform);
    const daemonPiProfile = processEnv(env, "PI_PROFILE", platform);
    const profileEnv = providerProfile ?? daemonOmpProfile ?? daemonPiProfile;
    const profileVar =
      providerOmpProfile !== undefined
        ? "OMP_PROFILE"
        : providerPiProfile !== undefined
          ? "PI_PROFILE"
          : daemonOmpProfile !== undefined
            ? "OMP_PROFILE"
            : "PI_PROFILE";
    if (profileEnv && (/[\\/]/.test(profileEnv) || profileEnv === "." || profileEnv === ".." || profileEnv.includes("\0"))) {
      return {
        origin: "unresolved",
        key: "omp:unresolved:profile",
        error: diag("source_env_invalid_profile", { variable: profileVar }),
      };
    }
    const agentDirEnv = providerAgentDir ?? processEnv(env, "PI_CODING_AGENT_DIR", platform);

    let directory: string;
    let origin: "provider" | "daemon" | "default";

    if (profileEnv && profileEnv !== "default") {
      directory = join(rootDir, "profiles", profileEnv, "agent");
      origin = providerProfile || providerConfigDir ? "provider" : "daemon";
    } else if (agentDirEnv) {
      const resolvedAgent = validateAbsolutePath(agentDirEnv, home, platform);
      if (!resolvedAgent) {
        return {
          origin: "unresolved",
          key: "omp:unresolved:env",
          error: diag("source_env_not_absolute", { variable: "PI_CODING_AGENT_DIR" }),
        };
      }
      directory = resolvedAgent;
      origin = providerAgentDir ? "provider" : "daemon";
    } else {
      directory = join(rootDir, "agent");
      origin = providerConfigDir ? "provider" : configDirEnv ? "daemon" : "default";
    }

    return {
      origin,
      key: JSON.stringify(["omp", origin, directory]),
      paths: async () => (await resolveOmpDirFiles(directory)).watchPaths,
      read: async () => {
        const files = await resolveOmpDirFiles(directory);
        return readOmpSource(files.modelsPath, files.configPath);
      },
    };
  },
};
