import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { effortLabel, type ModelSourceResult, type PaseoModel } from "../../shared/model";

// Only the catalog fields are accepted into the result; unrelated cache metadata is ignored.
const CodexCacheSchema = z.object({
  models: z.array(z.object({
    slug: z.string().min(1),
    display_name: z.string().optional(),
    description: z.string().optional(),
    default_reasoning_level: z.string().optional(),
    supported_reasoning_levels: z.array(z.object({
      effort: z.string().min(1),
      description: z.string().optional(),
    })).optional(),
    visibility: z.string().optional(),
  })),
});

type MultilineDelimiter = '"""' | "'''";

/** Tracks only string boundaries, so instruction text cannot become config syntax. */
function scanMultilineState(
  line: string,
  multiline: MultilineDelimiter | undefined,
): MultilineDelimiter | undefined {
  let quote: '"' | "'" | undefined;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (multiline !== undefined) {
      if (multiline === '"""' && character === "\\") {
        // Skip escaped characters in basic strings, including an escaped closing quote.
        index += 1;
      } else if (line.startsWith(multiline, index)) {
        index += 2;
        // TOML also permits one or two literal quotes immediately before the closing three.
        while (line[index + 1] === character) index += 1;
        multiline = undefined;
      }
    } else if (quote !== undefined) {
      if (quote === '"' && character === "\\") index += 1;
      else if (character === quote) quote = undefined;
    } else if (character === "#") {
      break;
    } else if (line.startsWith('"""', index) || line.startsWith("'''", index)) {
      multiline = character === '"' ? '"""' : "'''";
      index += 2;
    } else if (character === '"' || character === "'") {
      quote = character;
    }
  }
  return multiline;
}

/** Reads a single-line model string before the first TOML table. This is not a TOML parser. */
export function parseCodexTopLevelModel(toml: string): string | undefined {
  let multiline: MultilineDelimiter | undefined;
  for (const line of toml.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (multiline === undefined) {
      if (trimmed.startsWith("[")) break;
      const match = /^model\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')\s*(?:#.*)?$/.exec(trimmed);
      const value = match?.[1];
      if (value) {
        if (value.startsWith("'")) return value.slice(1, -1);
        try {
          return JSON.parse(value) as string;
        } catch {
          return undefined;
        }
      }
    }
    multiline = scanMultilineState(line, multiline);
  }
  return undefined;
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

export function parseCodexModels(cache: unknown, defaultModel?: string): PaseoModel[] {
  const parsed = CodexCacheSchema.safeParse(cache);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) =>
      `${issue.path.join(".") || "cache"}: ${issue.message}`,
    ).join("; ");
    throw new Error(`Invalid Codex models cache: ${issues}`);
  }

  return parsed.data.models
    .filter((model) => model.visibility === undefined || model.visibility === "list")
    .map((model) => {
      const description = stripDisplayNamePrefix(model.description, model.display_name);
      return {
        id: model.slug,
        label: model.display_name ?? model.slug,
        ...(description ? { description } : {}),
        ...(model.slug === defaultModel ? { isDefault: true } : {}),
        ...(model.supported_reasoning_levels?.length ? {
          thinkingOptions: model.supported_reasoning_levels.map(({ effort }) => ({
            id: effort,
            label: effortLabel(effort),
            ...(effort === model.default_reasoning_level ? { isDefault: true } : {}),
          })),
        } : {}),
      };
    });
}

function errorCode(error: unknown): string {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : "读取失败";
}

export async function readCodexSource(home: string): Promise<ModelSourceResult> {
  const cachePath = join(home, ".codex", "models_cache.json");
  const configPath = join(home, ".codex", "config.toml");
  let content: string;
  try {
    content = await readFile(cachePath, "utf8");
  } catch (error) {
    return { ok: false, error: `无法读取 ${cachePath} (${errorCode(error)})` };
  }

  let cache: unknown;
  try {
    cache = JSON.parse(content);
  } catch {
    // JSON parse errors may quote file contents; report only the file and failure kind.
    return { ok: false, error: `${cachePath}: 无效 JSON` };
  }

  const sources = [cachePath];
  let defaultModel: string | undefined;
  try {
    defaultModel = parseCodexTopLevelModel(await readFile(configPath, "utf8"));
    sources.push(configPath);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") {
      return { ok: false, error: `无法读取 ${configPath} (${errorCode(error)})` };
    }
  }

  try {
    return { ok: true, models: parseCodexModels(cache, defaultModel), sources };
  } catch (error) {
    return { ok: false, error: `${cachePath}: ${error instanceof Error ? error.message : "结构无效"}` };
  }
}
