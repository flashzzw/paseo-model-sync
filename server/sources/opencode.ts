import { extname, join } from "node:path";
import { z } from "zod";
import { diag, type Diagnostic } from "../../shared/diagnostics";
import { formatZodIssues, type PaseoModel, type PaseoThinkingOption } from "../../shared/model";
import { diagnosticError } from "../errors";
import {
  effortLabel,
  fileExists,
  isRecord,
  readSafeJsonFile,
  validateAbsolutePath,
  type ModelSourceResult,
} from "./io";
import { executableName, launchCommand, launchEnv, processEnv, type SourceFormatAdapter } from "./types";

// Only model catalog fields are read; apiKey / headers / auth options are intentionally ignored.
const OpenCodeVariantRecordSchema = z.record(
  z.string(),
  z.object({ disabled: z.boolean().optional() }).passthrough(),
);

const OpenCodeVariantArraySchema = z.array(
  z.object({ id: z.string().min(1), disabled: z.boolean().optional() }).passthrough(),
);

const OpenCodeModelSchema = z.object({
  id: z.string().min(1).optional(),
  modelID: z.string().min(1).optional(),
  name: z.string().optional(),
  disabled: z.boolean().optional(),
  variants: z.union([OpenCodeVariantRecordSchema, OpenCodeVariantArraySchema]).optional(),
}).passthrough();

const OpenCodeProviderSchema = z.object({
  name: z.string().optional(),
  disabled: z.boolean().optional(),
  models: z.record(z.string(), OpenCodeModelSchema).optional(),
}).passthrough();

const OpenCodeModelSelectionSchema = z.union([
  z.string(),
  z.object({
    providerID: z.string().min(1),
    model: z.string().min(1),
    variant: z.string().optional(),
  }).passthrough(),
]);

const OpenCodeConfigSchema = z.object({
  model: OpenCodeModelSelectionSchema.optional(),
  provider: z.record(z.string(), OpenCodeProviderSchema).optional(),
  providers: z.record(z.string(), OpenCodeProviderSchema).optional(),
}).passthrough();

interface DefaultSelection {
  modelId: string;
  variant?: string;
}

function parseDefaultSelection(raw: z.output<typeof OpenCodeModelSelectionSchema> | undefined): DefaultSelection | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const hash = trimmed.indexOf("#");
    if (hash !== -1) {
      const modelId = trimmed.slice(0, hash).trim();
      const variant = trimmed.slice(hash + 1).trim();
      return modelId ? { modelId, ...(variant ? { variant } : {}) } : undefined;
    }
    return { modelId: trimmed };
  }
  const providerId = raw.providerID.trim();
  const model = raw.model.trim();
  if (!providerId || !model) return undefined;
  const modelId = model.startsWith(`${providerId}/`) ? model : `${providerId}/${model}`;
  const variant = raw.variant?.trim();
  return { modelId, ...(variant ? { variant } : {}) };
}

function extractVariantIds(
  variants: z.output<typeof OpenCodeModelSchema>["variants"],
): string[] {
  if (!variants) return [];
  if (Array.isArray(variants)) {
    return variants
      .filter((item) => item.disabled !== true)
      .map((item) => item.id.trim())
      .filter((id) => id !== "");
  }
  return Object.entries(variants)
    .filter(([, cfg]) => cfg.disabled !== true)
    .map(([id]) => id.trim())
    .filter((id) => id !== "");
}

function openCodeThinkingOptions(variantIds: readonly string[], selectedVariant?: string): PaseoThinkingOption[] | undefined {
  if (variantIds.length === 0) return undefined;
  const unique = [...new Set(variantIds)].filter((id) => id !== "default");
  const matchedVariant = selectedVariant && unique.includes(selectedVariant) ? selectedVariant : undefined;
  return [
    { id: "default", label: "Default", ...(matchedVariant === undefined ? { isDefault: true } : {}) },
    ...unique.map((id) => ({
      id,
      label: effortLabel(id),
      ...(id === matchedVariant ? { isDefault: true } : {}),
    })),
  ];
}

/**
 * Supports both OpenCode v1 (`provider`) and v2 (`providers`) JSON/JSONC configs.
 * Models are addressed as `<providerId>/<modelId>` to match Paseo's OpenCode provider.
 */
export function parseOpenCodeModels(raw: unknown): PaseoModel[] {
  if (!isRecord(raw)) {
    throw diagnosticError("invalid_source_schema", { format: "opencode", detail: "config: expected object" });
  }
  const parsed = OpenCodeConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw diagnosticError("invalid_source_schema", {
      format: "opencode",
      detail: formatZodIssues(parsed.error.issues, "config"),
    });
  }

  const selection = parseDefaultSelection(parsed.data.model);
  const providerMaps = [parsed.data.providers, parsed.data.provider].filter(
    (entry): entry is Record<string, z.output<typeof OpenCodeProviderSchema>> => entry !== undefined,
  );

  const models = new Map<string, PaseoModel>();
  for (const providers of providerMaps) {
    for (const [providerId, provider] of Object.entries(providers)) {
      if (provider.disabled === true || !provider.models) continue;
      const providerLabel = provider.name?.trim() || providerId;
      for (const [modelKey, entry] of Object.entries(provider.models)) {
        if (entry.disabled === true) continue;
        const rawId = (entry.modelID ?? entry.id ?? modelKey).trim();
        if (!rawId) continue;
        const fullId = rawId.startsWith(`${providerId}/`) ? rawId : `${providerId}/${rawId}`;
        if (models.has(fullId)) continue;
        const isDefault = selection?.modelId === fullId;
        const variantIds = extractVariantIds(entry.variants);
        const thinkingOptions = openCodeThinkingOptions(variantIds, isDefault ? selection?.variant : undefined);
        const label = entry.name?.trim() || rawId;
        models.set(fullId, {
          id: fullId,
          label,
          description: providerLabel,
          ...(isDefault ? { isDefault: true } : {}),
          ...(thinkingOptions ? { thinkingOptions } : {}),
        });
      }
    }
  }

  return [...models.values()];
}

export async function readOpenCodeConfigFile(path: string): Promise<ModelSourceResult> {
  const json = await readSafeJsonFile(path, { jsonc: true });
  if (!json.ok) return { ok: false, error: json.error };

  try {
    return { ok: true, models: parseOpenCodeModels(json.data), sources: [path] };
  } catch (error) {
    if (error instanceof Error && "diagnostic" in error) {
      const base = (error as { diagnostic: Diagnostic }).diagnostic;
      return { ok: false, error: diag(base.code, { ...base.params, path }) };
    }
    return {
      ok: false,
      error: diag("invalid_source_schema", { format: "opencode", path, detail: "invalid schema" }),
    };
  }
}

async function resolveOpenCodeDirFiles(dir: string): Promise<{ watchPaths: string[]; activePath: string }> {
  const jsoncPath = join(dir, "opencode.jsonc");
  const jsonPath = join(dir, "opencode.json");
  if (await fileExists(jsoncPath)) {
    return { watchPaths: [jsoncPath], activePath: jsoncPath };
  }
  if (await fileExists(jsonPath)) {
    return { watchPaths: [jsoncPath, jsonPath], activePath: jsonPath };
  }
  return { watchPaths: [jsoncPath, jsonPath], activePath: jsoncPath };
}

export const opencodeSourceAdapter: SourceFormatAdapter = {
  descriptor: {
    id: "opencode",
    extensions: [".json", ".jsonc"],
    hasDefaultPath: true,
    supportsOverride: true,
    placeholderPosix: "~/.config/opencode/opencode.jsonc",
    placeholderWin32: "C:\\Users\\you\\.config\\opencode\\opencode.jsonc",
  },
  autoBindBaseProviders: ["opencode"],
  locate({ home, platform, env, chain, overridePath }) {
    if (overridePath !== undefined) {
      const path = validateAbsolutePath(overridePath, home, platform);
      if (!path) {
        return { origin: "unresolved", key: "opencode:unresolved:path", error: diag("source_path_not_absolute") };
      }
      const ext = extname(path).toLowerCase();
      if (ext !== ".json" && ext !== ".jsonc") {
        return {
          origin: "unresolved",
          key: `opencode:unresolved:ext:${path}`,
          error: diag("source_path_invalid_format", { format: "opencode", expected: ".json / .jsonc" }),
        };
      }
      return {
        origin: "override",
        key: JSON.stringify(["opencode", "override", path]),
        paths: async () => [path],
        read: () => readOpenCodeConfigFile(path),
      };
    }

    const inlineContent =
      launchEnv(chain, "OPENCODE_CONFIG_CONTENT", platform) ??
      processEnv(env, "OPENCODE_CONFIG_CONTENT", platform);
    if (inlineContent !== undefined && inlineContent.trim() !== "") {
      return {
        origin: "unresolved",
        key: "opencode:unresolved:inline-content",
        error: diag("source_inline_config_override", { variable: "OPENCODE_CONFIG_CONTENT" }),
      };
    }

    const providerFile = launchEnv(chain, "OPENCODE_CONFIG", platform);
    const providerDir = launchEnv(chain, "OPENCODE_CONFIG_DIR", platform);
    const command = launchCommand(chain);
    if (
      providerFile === undefined &&
      providerDir === undefined &&
      command.defined &&
      executableName(command.argv) !== "opencode"
    ) {
      return {
        origin: "unresolved",
        key: "opencode:unresolved:command",
        error: diag("source_custom_command", { variable: "OPENCODE_CONFIG" }),
      };
    }

    const explicitFile = providerFile ?? processEnv(env, "OPENCODE_CONFIG", platform);
    if (explicitFile) {
      const resolvedFile = validateAbsolutePath(explicitFile, home, platform);
      if (!resolvedFile) {
        return {
          origin: "unresolved",
          key: "opencode:unresolved:config-env",
          error: diag("source_env_not_absolute", { variable: "OPENCODE_CONFIG" }),
        };
      }
      const origin = providerFile ? "provider" : "daemon";
      return {
        origin,
        key: JSON.stringify(["opencode", origin, "file", resolvedFile]),
        paths: async () => [resolvedFile],
        read: () => readOpenCodeConfigFile(resolvedFile),
      };
    }

    const configuredDir = providerDir ?? processEnv(env, "OPENCODE_CONFIG_DIR", platform);
    let directory: string;
    let origin: "provider" | "daemon" | "default";

    if (configuredDir) {
      const resolvedDir = validateAbsolutePath(configuredDir, home, platform);
      if (!resolvedDir) {
        return {
          origin: "unresolved",
          key: "opencode:unresolved:dir-env",
          error: diag("source_env_not_absolute", { variable: "OPENCODE_CONFIG_DIR" }),
        };
      }
      directory = resolvedDir;
      origin = providerDir ? "provider" : "daemon";
    } else {
      const providerXdg = launchEnv(chain, "XDG_CONFIG_HOME", platform);
      const xdg = providerXdg ?? processEnv(env, "XDG_CONFIG_HOME", platform);
      if (xdg) {
        const resolvedXdg = validateAbsolutePath(xdg, home, platform);
        if (!resolvedXdg) {
          return {
            origin: "unresolved",
            key: "opencode:unresolved:xdg",
            error: diag("source_env_not_absolute", { variable: "XDG_CONFIG_HOME" }),
          };
        }
        directory = join(resolvedXdg, "opencode");
        origin = providerXdg ? "provider" : "daemon";
      } else {
        directory = join(home, ".config", "opencode");
        origin = "default";
      }
    }

    return {
      origin,
      key: JSON.stringify(["opencode", origin, "dir", directory]),
      paths: async () => (await resolveOpenCodeDirFiles(directory)).watchPaths,
      read: async () => {
        const { activePath } = await resolveOpenCodeDirFiles(directory);
        return readOpenCodeConfigFile(activePath);
      },
    };
  },
};
