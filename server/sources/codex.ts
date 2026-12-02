import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parse as parseToml, type TomlTable } from "smol-toml";
import { z } from "zod";
import { effortLabel, type ModelSourceResult, type PaseoModel } from "../../shared/model";
import { formatZodIssues, fsErrorCode, isMissingFile, readSafeJsonFile } from "../errors";

// Codex serializes Rust `Option` fields as null, so an optional catalog field can be absent or
// null. Both mean "unset" here.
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

function parseCodexConfig(toml: string): TomlTable {
  const withoutBom = toml.startsWith("\uFEFF") ? toml.slice(1) : toml;
  return parseToml(withoutBom);
}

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
    throw new Error(`Codex 模型缓存结构无效：${formatZodIssues(parsed.error.issues, "cache")}`);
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

/**
 * Normal Codex launches read config.toml. Modern named profiles live in
 * <name>.config.toml and are only selected through an explicit --profile, which
 * this source does not receive yet, so magpie.config.toml is deliberately ignored.
 */
function codexPaths(home: string, configDir?: string, explicitConfig?: string) {
  const directory = configDir || process.env.CODEX_HOME || join(home, ".codex");
  return {
    cachePath: join(directory, "models_cache.json"),
    configPath: explicitConfig ?? join(directory, "config.toml"),
  };
}

function resolveCatalogPath(configPath: string, value: string, home: string): string | undefined {
  if (value === "") return undefined;
  const expanded = value === "~"
    ? home
    : value.startsWith("~/") || (process.platform === "win32" && value.startsWith("~\\"))
      ? join(home, value.slice(2))
      : value;
  return resolve(dirname(configPath), expanded);
}

type CodexConfig =
  | { state: "missing" }
  | { state: "valid"; table: TomlTable }
  | { state: "error"; error: string };

async function readCodexConfig(configPath: string): Promise<CodexConfig> {
  let text: string;
  try {
    text = await readFile(configPath, "utf8");
  } catch (error) {
    return isMissingFile(error)
      ? { state: "missing" }
      : { state: "error", error: `${configPath}：无法读取（${fsErrorCode(error) ?? "读取失败"}）` };
  }

  try {
    return { state: "valid", table: parseCodexConfig(text) };
  } catch {
    return { state: "error", error: `${configPath}：TOML 格式无效` };
  }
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
  | { ok: false; error: string };

function readEffectiveCodexSettings(
  table: TomlTable | undefined,
  configPath: string,
  home: string,
): EffectiveSettingsResult {
  const model = stringSetting(table, "model");
  if (model.state === "invalid") {
    return { ok: false, error: `${configPath}：model 必须是字符串` };
  }

  const effort = stringSetting(table, "model_reasoning_effort");
  if (effort.state === "invalid") {
    return { ok: false, error: `${configPath}：model_reasoning_effort 必须是字符串` };
  }

  const catalog = stringSetting(table, "model_catalog_json");
  if (catalog.state === "invalid") {
    return { ok: false, error: `${configPath}：model_catalog_json 必须是字符串` };
  }

  let catalogPath: string | undefined;
  if (catalog.state === "valid") {
    catalogPath = resolveCatalogPath(configPath, catalog.value, home);
    if (catalogPath === undefined) {
      return { ok: false, error: `${configPath}：model_catalog_json 不能为空` };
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
export async function codexSourcePaths(home: string, configDir?: string, explicitConfig?: string): Promise<string[]> {
  const { cachePath, configPath } = codexPaths(home, configDir, explicitConfig);
  const config = await readCodexConfig(configPath);
  if (config.state === "error") return [configPath];
  if (config.state === "missing") return explicitConfig ? [configPath] : [configPath, cachePath];

  const effective = readEffectiveCodexSettings(config.table, configPath, home);
  if (!effective.ok) return [configPath];
  return [configPath, effective.settings.catalogPath ?? cachePath];
}

export async function readCodexSource(home: string, configDir?: string, explicitConfig?: string): Promise<ModelSourceResult> {
  const { cachePath, configPath } = codexPaths(home, configDir, explicitConfig);
  const config = await readCodexConfig(configPath);
  if (config.state === "error") return { ok: false, error: config.error };
  if (config.state === "missing" && explicitConfig) return { ok: false, error: `${configPath}：文件不存在` };

  const effective = readEffectiveCodexSettings(
    config.state === "valid" ? config.table : undefined,
    configPath,
    home,
  );
  if (!effective.ok) return effective;

  const catalogPath = effective.settings.catalogPath ?? cachePath;
  const sources = config.state === "valid" ? [catalogPath, configPath] : [catalogPath];
  return readCodexCatalog(catalogPath, sources, effective.settings);
}

export async function readCodexCatalog(
  catalogPath: string,
  sources = [catalogPath],
  settings: EffectiveCodexSettings = {},
): Promise<ModelSourceResult> {
  const json = await readSafeJsonFile(catalogPath);
  if (!json.ok) return json;

  try {
    return {
      ok: true,
      models: parseCodexModels(
        json.data,
        settings.model,
        settings.modelReasoningEffort,
      ),
      sources,
    };
  } catch (error) {
    return { ok: false, error: `${catalogPath}：${error instanceof Error ? error.message : "结构无效"}` };
  }
}
