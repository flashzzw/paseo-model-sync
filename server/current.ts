import { z } from "zod";
import { PaseoModelSchema, type PaseoModel } from "../shared/model";
import type { SyncProvider, SyncTarget } from "../shared/settings";
import { formatZodIssues, ModelSyncError } from "./errors";

export type CurrentModelsConfig = {
  readonly providers?: Readonly<
    Partial<Record<SyncProvider, Readonly<Partial<Record<SyncTarget, unknown>>>>>
  >;
};

export function readCurrentModels(
  config: CurrentModelsConfig,
  provider: SyncProvider,
  target: SyncTarget,
): PaseoModel[] | undefined {
  const configured = config.providers?.[provider]?.[target];
  if (configured === undefined) return undefined;

  const parsed = z.array(PaseoModelSchema).safeParse(configured);
  if (parsed.success) return parsed.data;

  const issues = formatZodIssues(parsed.error.issues, "<root>");
  throw new ModelSyncError(
    `Paseo 当前模型配置无效（${provider} / ${target}）：${issues}`,
  );
}
