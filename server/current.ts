import { z } from "zod";
import { PaseoModelSchema, type PaseoModel } from "../shared/model";
import type { SyncProvider, SyncTarget } from "../shared/settings";
import { ModelSyncError } from "./errors";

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

  const issues = parsed.error.issues
    .map((issue) => `${issue.path.length === 0 ? "<root>" : issue.path.join(".")}: ${issue.message}`)
    .join("; ");
  throw new ModelSyncError(
    `Invalid current models for provider "${provider}" target "${target}": ${issues}`,
  );
}
