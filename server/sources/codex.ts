import { dirname, extname, join, resolve } from "node:path";
import type { TomlTable } from "smol-toml";
import { z } from "zod";
import { diag, type Diagnostic } from "../../shared/diagnostics";
import { formatZodIssues, type PaseoModel } from "../../shared/model";
import { diagnosticError } from "../errors";
import {
  effortLabel,
  expandHome,
  readSafeJsonFile,
  readSafeTomlFile,
  validateAbsolutePath,
  type ModelSourceResult,
} from "./io";
import { executableName, launchCommand, launchEnv, processEnv, type SourceFormatAdapter } from "./types";

// Codex serializes Rust `Option` fields as null, so an optional catalog field can be absent or null.
const optionalString = z.string().nullish().transform((value) => value ?? undefined);

// Only the catalog fields are accepted into the result; unrelated cache metadata is ignored.
const CodexCacheSchema = z.object({
  models: z.array(z.object({
    slug: z.string().min(1),
    display_name: optionalString,
    description: optionalString,
    default_reasoning_level: optionalString,
    supported_reasoning_levels: z.array(z.object({
      effort: z.string().min(1),
      description: optionalString,
    })).nullish().transform((value) => value ?? undefined),
    visibility: optionalString,
  })),
});

/**
 * Drops the part of a description that repeats the display name. Magpie writes descriptions as the
 * display name minus its last " · " segment followed by "via magpie", so try the full name first,
 * then ever-shorter leading runs of its segments (at least one), stopping at a word boundary.
 */
function stripDisplayNamePrefix(description: string | undefined, displayName: string | undefined): string | undefined {
  if (description === undefined || displayName === undefined) return description;
  const segments = displayName.split(" · ");
  for (let count = segments.length; count >= 1; count -= 1) {
    const prefix = segments.slice(0, count).join(" · ");
    const rest = description.slice(prefix.length);
    if (description.startsWith(prefix) && (rest === "" || /^\s/.test(rest))) return rest.trimStart();
  }
  return description;
}

export function parseCodexModels(
  cache: unknown,
  defaultModel?: string,
  defaultReasoningEffort?: string,
): PaseoModel[] {
  const parsed = CodexCacheSchema.safeParse(cache);
  if (!parsed.success) {
    throw diagnosticError("invalid_source_schema", {
      format: "codex",
      detail: formatZodIssues(parsed.error.issues, "cache"),
    });
  }

  return parsed.data.models
    .filter((model) => model.visibility === undefined || model.visibility === "list")
    .map((model) => {
      const description = stripDisplayNamePrefix(model.description, model.display_name);
      const configuredDefault = model.slug === defaultModel
        && model.supported_reasoning_levels?.some(({ effort }) => effort === defaultReasoningEffort)
        ? defaultReasoningEffort
        : undefined;
      return {
        id: model.slug,
        label: model.display_name?.trim() ? model.display_name : model.slug,
        ...(description ? { description } : {}),
        ...(model.slug === defaultModel ? { isDefault: true } : {}),
        ...(model.supported_reasoning_levels?.length ? {
          thinkingOptions: model.supported_reasoning_levels.map(({ effort }) => ({
            id: effort,
            label: effortLabel(effort),
            ...(effort === (configuredDefault ?? model.default_reasoning_level) ? { isDefault: true } : {}),
          })),
        } : {}),
      };
    });
}

function codexPaths(home: string, configDir?: string, explicitConfig?: string) {
  const directory = configDir || process.env.CODEX_HOME || join(home, ".codex");
  return {
    cachePath: join(directory, "models_cache.json"),
    configPath: explicitConfig ?? join(directory, "config.toml"),
  };
}

function resolveCatalogPath(configPath: string, value: string, home: string, platform: NodeJS.Platform): string | undefined {
  if (value === "") return undefined;
  return resolve(dirname(configPath), expandHome(value, home, platform));
}

type StringSetting =
  | { state: "missing" }
  | { state: "valid"; value: string }
  | { state: "invalid" };

function stringSetting(table: TomlTable | undefined, key: string): StringSetting {
  if (table === undefined || !Object.hasOwn(table, key)) return { state: "missing" };
  const value = table[key];
  return typeof value === "string" ? { state: "valid", value } : { state: "invalid" };
}

interface EffectiveCodexSettings {
  model?: string;
  modelReasoningEffort?: string;
  catalogPath?: string;
}

type EffectiveSettingsResult =
  | { ok: true; settings: EffectiveCodexSettings }
  | { ok: false; error: Diagnostic };

function readEffectiveCodexSettings(
  table: TomlTable | undefined,
  configPath: string,
  home: string,
  platform: NodeJS.Platform,
): EffectiveSettingsResult {
  const model = stringSetting(table, "model");
  if (model.state === "invalid") {
    return { ok: false, error: diag("invalid_config_field", { path: configPath, field: "model", expected: "string" }) };
  }

  const effort = stringSetting(table, "model_reasoning_effort");
  if (effort.state === "invalid") {
    return {
      ok: false,
      error: diag("invalid_config_field", { path: configPath, field: "model_reasoning_effort", expected: "string" }),
    };
  }

  const catalog = stringSetting(table, "model_catalog_json");
  if (catalog.state === "invalid") {
    return {
      ok: false,
      error: diag("invalid_config_field", { path: configPath, field: "model_catalog_json", expected: "string" }),
    };
  }

  let catalogPath: string | undefined;
  if (catalog.state === "valid") {
    catalogPath = resolveCatalogPath(configPath, catalog.value, home, platform);
    if (catalogPath === undefined) {
      return {
        ok: false,
        error: diag("invalid_config_field", { path: configPath, field: "model_catalog_json", expected: "non-empty" }),
      };
    }
  }

  return {
    ok: true,
    settings: {
      ...(model.state === "valid" ? { model: model.value } : {}),
      ...(effort.state === "valid" ? { modelReasoningEffort: effort.value } : {}),
      ...(catalogPath === undefined ? {} : { catalogPath }),
    },
  };
}

/**
 * Paths for a runtime watcher. A valid catalog setting takes precedence over the legacy cache.
 * Invalid config is represented by watching config.toml itself so a repair triggers a re-read.
 */
export async function codexSourcePaths(
  home: string,
  configDir?: string,
  explicitConfig?: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string[]> {
  const { cachePath, configPath } = codexPaths(home, configDir, explicitConfig);
  const config = await readSafeTomlFile(configPath);
  if (!config.ok) {
    return config.missing && !explicitConfig ? [configPath, cachePath] : [configPath];
  }

  const effective = readEffectiveCodexSettings(config.data, configPath, home, platform);
  if (!effective.ok) return [configPath];
  return [configPath, effective.settings.catalogPath ?? cachePath];
}

export async function readCodexSource(
  home: string,
  configDir?: string,
  explicitConfig?: string,
  platform: NodeJS.Platform = process.platform,
): Promise<ModelSourceResult> {
  const { cachePath, configPath } = codexPaths(home, configDir, explicitConfig);
  const config = await readSafeTomlFile(configPath);
  if (!config.ok) {
    if (!config.missing || explicitConfig) return { ok: false, error: config.error };
  }

  const effective = readEffectiveCodexSettings(
    config.ok ? config.data : undefined,
    configPath,
    home,
    platform,
  );
  if (!effective.ok) return effective;

  const catalogPath = effective.settings.catalogPath ?? cachePath;
  const sources = config.ok ? [catalogPath, configPath] : [catalogPath];
  return readCodexCatalog(catalogPath, sources, effective.settings);
}

export async function readCodexCatalog(
  catalogPath: string,
  sources = [catalogPath],
  settings: EffectiveCodexSettings = {},
): Promise<ModelSourceResult> {
  const json = await readSafeJsonFile(catalogPath);
  if (!json.ok) return { ok: false, error: json.error };

  try {
    return {
      ok: true,
      models: parseCodexModels(json.data, settings.model, settings.modelReasoningEffort),
      sources,
    };
  } catch (error) {
    if (error instanceof Error && "diagnostic" in error) {
      const base = (error as { diagnostic: Diagnostic }).diagnostic;
      return { ok: false, error: diag(base.code, { ...base.params, path: catalogPath }) };
    }
    return {
      ok: false,
      error: diag("invalid_source_schema", { format: "codex", path: catalogPath, detail: "invalid schema" }),
    };
  }
}

function hasCodexSourceOverrideArgs(args: readonly string[]): boolean {
  return args.some((arg, i) => {
    if (/^--profile(=|$)|^-p/.test(arg)) return true;
    const override = arg === "-c" || arg === "--config"
      ? args[i + 1]
      : /^(?:-c|--config=)(.*)$/.exec(arg)?.[1];
    return override !== undefined && /^\s*(model_catalog_json|model|model_reasoning_effort)\s*=/.test(override);
  });
}

export const codexSourceAdapter: SourceFormatAdapter = {
  descriptor: {
    id: "codex",
    extensions: [".toml", ".json"],
    hasDefaultPath: true,
    supportsOverride: true,
    placeholderPosix: "~/.codex/config.toml",
    placeholderWin32: "C:\\Users\\you\\.codex\\config.toml",
  },
  autoBindBaseProviders: ["codex"],
  locate({ home, platform, env, chain, overridePath }) {
    if (overridePath !== undefined) {
      const path = validateAbsolutePath(overridePath, home, platform);
      if (!path) {
        return { origin: "unresolved", key: "codex:unresolved:path", error: diag("source_path_not_absolute") };
      }
      const ext = extname(path).toLowerCase();
      if (ext === ".toml") {
        return {
          origin: "override",
          key: JSON.stringify(["codex", "override-toml", path]),
          paths: () => codexSourcePaths(home, dirname(path), path, platform),
          read: () => readCodexSource(home, dirname(path), path, platform),
        };
      }
      if (ext === ".json") {
        return {
          origin: "override",
          key: JSON.stringify(["codex", "override-json", path]),
          paths: async () => [path],
          read: () => readCodexCatalog(path),
        };
      }
      return {
        origin: "unresolved",
        key: `codex:unresolved:ext:${path}`,
        error: diag("source_path_invalid_format", { format: "codex", expected: ".toml / .json" }),
      };
    }

    const command = launchCommand(chain);
    if (hasCodexSourceOverrideArgs(command.argv.slice(1))) {
      return { origin: "unresolved", key: "codex:unresolved:args", error: diag("source_args_override") };
    }

    const providerDir = launchEnv(chain, "CODEX_HOME", platform);
    const configuredDir = providerDir ?? processEnv(env, "CODEX_HOME", platform);
    if (providerDir === undefined && command.defined && executableName(command.argv) !== "codex") {
      return {
        origin: "unresolved",
        key: "codex:unresolved:command",
        error: diag("source_custom_command", { variable: "CODEX_HOME" }),
      };
    }

    const directory = configuredDir ? validateAbsolutePath(configuredDir, home, platform) : join(home, ".codex");
    if (!directory) {
      return {
        origin: "unresolved",
        key: "codex:unresolved:env",
        error: diag("source_env_not_absolute", { variable: "CODEX_HOME" }),
      };
    }

    const origin = providerDir ? "provider" : configuredDir ? "daemon" : "default";
    return {
      origin,
      key: JSON.stringify(["codex", origin, directory]),
      paths: () => codexSourcePaths(home, directory, undefined, platform),
      read: () => readCodexSource(home, directory, undefined, platform),
    };
  },
};
