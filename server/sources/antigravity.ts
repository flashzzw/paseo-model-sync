import { extname, join, win32 } from "node:path";
import { z } from "zod";
import { diag, type Diagnostic } from "../../shared/diagnostics";
import { formatZodIssues, type PaseoModel, type PaseoThinkingOption } from "../../shared/model";
import { diagnosticError } from "../errors";
import {
  EFFORT_ORDER,
  effortLabel,
  isRecord,
  readSafeJsonFile,
  validateAbsolutePath,
  type ModelSourceResult,
} from "./io";
import { processEnv, type SourceFormatAdapter } from "./types";

const MAGPIE_PREFIX = "magpie/";

const CustomModelRowSchema = z.object({
  modelName: z.string(),
  thinkingLevel: z.string().optional(),
  label: z.string().optional(),
});

interface CanonicalRow {
  alias: string;
  modelName: string;
  thinkingLevel?: string;
  label?: string;
}

interface ModelRows {
  baseRows: CanonicalRow[];
  presetRows: CanonicalRow[];
  allRows: CanonicalRow[];
}

function nonEmpty(value: string): boolean {
  return value.trim() !== "";
}

function firstMeaningfulLabel(rows: readonly CanonicalRow[]): string | undefined {
  return rows.find((row) => row.label !== undefined && nonEmpty(row.label))?.label;
}

function invalidStructure(detail: string) {
  return diagnosticError("invalid_source_schema", { format: "antigravity-magpie", detail });
}

function validateSettingsRoot(settings: unknown): {
  model: string | undefined;
  customModels: Record<string, unknown>;
} {
  if (!isRecord(settings)) {
    throw invalidStructure("settings must be an object");
  }
  if (settings.model !== undefined && typeof settings.model !== "string") {
    throw invalidStructure("model must be a string");
  }
  if (!isRecord(settings.customModelsConfig)) {
    throw invalidStructure("missing customModelsConfig");
  }
  if (!isRecord(settings.customModelsConfig.customModels)) {
    throw invalidStructure("customModelsConfig.customModels must be an object");
  }

  return {
    model: settings.model,
    customModels: settings.customModelsConfig.customModels,
  };
}

function parseRelevantRows(customModels: Record<string, unknown>): CanonicalRow[] {
  const rows: CanonicalRow[] = [];

  for (const [index, [alias, rawRow]] of Object.entries(customModels).entries()) {
    if (!alias.startsWith(MAGPIE_PREFIX)) continue;

    const parsed = CustomModelRowSchema.safeParse(rawRow);
    if (!parsed.success) {
      throw invalidStructure(`entry ${index}: ${formatZodIssues(parsed.error.issues, "row")}`);
    }

    const modelName = parsed.data.modelName;
    const thinkingLevel = parsed.data.thinkingLevel;
    if (!nonEmpty(modelName)) {
      throw invalidStructure("modelName must be a non-empty string");
    }
    if (thinkingLevel !== undefined && !nonEmpty(thinkingLevel)) {
      throw invalidStructure("thinkingLevel must be a non-empty string");
    }
    if (thinkingLevel === "default") {
      throw invalidStructure("thinkingLevel cannot use reserved value 'default'");
    }

    const expectedAlias = thinkingLevel === undefined
      ? `${MAGPIE_PREFIX}${modelName}`
      : `${MAGPIE_PREFIX}${modelName}:${thinkingLevel}`;
    if (alias !== expectedAlias) {
      throw invalidStructure("Magpie alias does not match modelName/thinkingLevel");
    }

    rows.push({
      alias,
      modelName,
      ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
      ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
    });
  }

  return rows;
}

function groupRows(rows: readonly CanonicalRow[]): Map<string, ModelRows> {
  const groups = new Map<string, ModelRows>();

  for (const row of rows) {
    const existing = groups.get(row.modelName);
    const group = existing ?? {
      baseRows: [],
      presetRows: [],
      allRows: [],
    };
    group.allRows.push(row);
    if (row.thinkingLevel === undefined) group.baseRows.push(row);
    else group.presetRows.push(row);
    if (existing === undefined) groups.set(row.modelName, group);
  }

  for (const group of groups.values()) {
    if (group.baseRows.length === 0) {
      throw invalidStructure("each Magpie model must include a base alias row");
    }
  }

  return groups;
}

function selectedThinking(
  model: string | undefined,
  groups: ReadonlyMap<string, ModelRows>,
): { modelName: string; thinkingLevel?: string } | undefined {
  if (model === undefined || !model.startsWith(MAGPIE_PREFIX)) return undefined;

  for (const [modelName, group] of groups) {
    const selected = group.allRows.find((row) => row.alias === model);
    if (selected !== undefined) {
      return {
        modelName,
        ...(selected.thinkingLevel !== undefined ? { thinkingLevel: selected.thinkingLevel } : {}),
      };
    }
  }

  throw invalidStructure("model references a missing Magpie alias");
}

function thinkingOptions(
  group: ModelRows,
  selectedLevel: string | undefined,
): PaseoThinkingOption[] {
  const defaultIsSelected = selectedLevel === undefined;
  const available = group.presetRows.map((row) => row.thinkingLevel!);
  const levels = [
    ...EFFORT_ORDER.filter((level) => available.includes(level)),
    ...available.filter((level) => !(EFFORT_ORDER as readonly string[]).includes(level)),
  ];
  return [
    { id: "default", label: "Default", ...(defaultIsSelected ? { isDefault: true } : {}) },
    ...levels.map((level) => ({
      id: level,
      label: effortLabel(level),
      ...(level === selectedLevel ? { isDefault: true } : {}),
    })),
  ];
}

export function parseAntigravityModels(settings: unknown): PaseoModel[] {
  const { model, customModels } = validateSettingsRoot(settings);
  if (Object.keys(customModels).length === 0) return [];

  const rows = parseRelevantRows(customModels);
  if (rows.length === 0) {
    throw invalidStructure("no Magpie model rows found");
  }

  const groups = groupRows(rows);
  const selected = selectedThinking(model, groups);

  return [...groups].map(([modelName, group]) => {
    const label = firstMeaningfulLabel(group.baseRows)
      ?? firstMeaningfulLabel(group.allRows)
      ?? modelName;
    const selectedLevel = selected?.modelName === modelName ? selected.thinkingLevel : undefined;
    return {
      id: modelName,
      label,
      ...(selected?.modelName === modelName ? { isDefault: true } : {}),
      thinkingOptions: thinkingOptions(group, selectedLevel),
    };
  });
}

export function antigravitySettingsPath(
  home: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === "win32"
    ? win32.join(home, ".gemini", "antigravity-cli", "magpie-settings.json")
    : join(home, ".gemini", "antigravity-cli", "magpie-settings.json");
}

/**
 * Default optional trigger watch paths for Antigravity in `discovery-refresh` mode:
 * - Magpie's `magpie-settings.json` (updated when the user enables/toggles models in Magpie)
 * - `paseo-agy-magpie`'s `adapter.json` (updated when gateway endpoint/adapter config changes)
 * Both files are optional triggers — missing files never produce errors.
 */
export function antigravityDefaultWatchPaths(
  home: string,
  env: Readonly<Record<string, string | undefined>> = {},
  platform: NodeJS.Platform = process.platform,
): string[] {
  const joinPath = platform === "win32" ? win32.join : join;
  const rawPaseoHome = processEnv(env, "PASEO_HOME", platform);
  const resolvedPaseoHome =
    (rawPaseoHome ? validateAbsolutePath(rawPaseoHome, home, platform) : undefined) ??
    joinPath(home, ".paseo");

  const candidates = [
    antigravitySettingsPath(home, platform),
    joinPath(resolvedPaseoHome, "plugin-data", "agy-magpie", "adapter.json"),
  ];
  const unique: string[] = [];
  for (const candidate of candidates) {
    const normalized = validateAbsolutePath(candidate, home, platform) ?? candidate;
    if (!unique.includes(normalized)) unique.push(normalized);
  }
  return unique;
}

export async function readAntigravitySource(path: string): Promise<ModelSourceResult> {
  const json = await readSafeJsonFile(path);
  if (!json.ok) return { ok: false, error: json.error };

  try {
    return { ok: true, models: parseAntigravityModels(json.data), sources: [path] };
  } catch (error) {
    if (error instanceof Error && "diagnostic" in error) {
      const base = (error as { diagnostic: Diagnostic }).diagnostic;
      return { ok: false, error: diag(base.code, { ...base.params, path }) };
    }
    return {
      ok: false,
      error: diag("invalid_source_schema", { format: "antigravity-magpie", path, detail: "invalid schema" }),
    };
  }
}

export const antigravityMagpieSourceAdapter: SourceFormatAdapter = {
  descriptor: {
    id: "antigravity-magpie",
    extensions: [".json"],
    hasDefaultPath: true,
    supportsOverride: true,
    placeholderPosix: "~/.gemini/antigravity-cli/magpie-settings.json",
    placeholderWin32: "C:\\Users\\you\\.gemini\\antigravity-cli\\magpie-settings.json",
  },
  fileSyncFallbackProviderIds: ["antigravity"],
  locate({ home, platform, overridePath }) {
    if (overridePath !== undefined) {
      const path = validateAbsolutePath(overridePath, home, platform);
      if (!path) {
        return { origin: "unresolved", key: "antigravity-magpie:unresolved:path", error: diag("source_path_not_absolute") };
      }
      if (extname(path).toLowerCase() !== ".json") {
        return {
          origin: "unresolved",
          key: `antigravity-magpie:unresolved:ext:${path}`,
          error: diag("source_path_invalid_format", { format: "antigravity-magpie", expected: ".json" }),
        };
      }
      return {
        origin: "override",
        key: JSON.stringify(["antigravity-magpie", "override", path]),
        paths: async () => [path],
        read: () => readAntigravitySource(path),
      };
    }

    const defaultPath = antigravitySettingsPath(home, platform);
    return {
      origin: "default",
      key: JSON.stringify(["antigravity-magpie", "default", defaultPath]),
      paths: async () => [defaultPath],
      read: () => readAntigravitySource(defaultPath),
    };
  },
};
