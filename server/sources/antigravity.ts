import { join } from "node:path";
import { z } from "zod";
import {
  effortLabel,
  type ModelSourceResult,
  type PaseoModel,
  type PaseoThinkingOption,
} from "../../shared/model";
import { formatZodIssues, ModelSyncError, readSafeJsonFile } from "../errors";

const MAGPIE_PREFIX = "magpie/";
const EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"];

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: string): boolean {
  return value.trim() !== "";
}

function firstMeaningfulLabel(rows: readonly CanonicalRow[]): string | undefined {
  return rows.find((row) => row.label !== undefined && nonEmpty(row.label))?.label;
}

function invalidStructure(detail: string): ModelSyncError {
  return new ModelSyncError(`Antigravity Magpie 配置结构无效：${detail}`);
}

function validateSettingsRoot(settings: unknown): {
  model: string | undefined;
  customModels: Record<string, unknown>;
} {
  if (!isRecord(settings)) {
    throw invalidStructure("settings 必须是对象");
  }
  if (settings.model !== undefined && typeof settings.model !== "string") {
    throw invalidStructure("model 必须是字符串");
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
      throw invalidStructure(
        `entry ${index}: ${formatZodIssues(parsed.error.issues, "row")}`,
      );
    }

    const modelName = parsed.data.modelName;
    const thinkingLevel = parsed.data.thinkingLevel;
    if (!nonEmpty(modelName)) {
      throw invalidStructure("modelName 必须是非空字符串");
    }
    if (thinkingLevel !== undefined && !nonEmpty(thinkingLevel)) {
      throw invalidStructure("thinkingLevel 必须是非空字符串");
    }
    if (thinkingLevel === "default") {
      throw invalidStructure("thinkingLevel 不能使用保留值 default");
    }

    const expectedAlias = thinkingLevel === undefined
      ? `${MAGPIE_PREFIX}${modelName}`
      : `${MAGPIE_PREFIX}${modelName}:${thinkingLevel}`;
    if (alias !== expectedAlias) {
      throw invalidStructure("Magpie alias 与 modelName/thinkingLevel 不一致");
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
      throw invalidStructure("每个 Magpie 模型都必须有基础 alias row");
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
    if (selected !== undefined) return { modelName, ...(selected.thinkingLevel !== undefined
      ? { thinkingLevel: selected.thinkingLevel }
      : {}) };
  }

  throw invalidStructure("model 指向的 Magpie alias 不存在");
}

function thinkingOptions(
  group: ModelRows,
  selectedLevel: string | undefined,
): PaseoThinkingOption[] {
  const defaultIsSelected = selectedLevel === undefined;
  const available = group.presetRows.map((row) => row.thinkingLevel!);
  const levels = [
    ...EFFORT_ORDER.filter((level) => available.includes(level)),
    ...available.filter((level) => !EFFORT_ORDER.includes(level)),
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
    throw invalidStructure("没有 Magpie 模型 rows");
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

export function antigravitySettingsPath(home: string): string {
  return join(home, ".gemini", "antigravity-cli", "magpie-settings.json");
}

export async function readAntigravitySource(path: string): Promise<ModelSourceResult> {
  const json = await readSafeJsonFile(path);
  if (!json.ok) return json;

  try {
    return { ok: true, models: parseAntigravityModels(json.data), sources: [path] };
  } catch (error) {
    return {
      ok: false,
      error: `${path}：${error instanceof Error ? error.message : "结构无效"}`,
    };
  }
}
