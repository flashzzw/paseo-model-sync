import type { RpcOutput } from "@getpaseo/plugin";
import type { ModelSourceResult, PaseoModel } from "../shared/model";
import type { previewRpc } from "../shared/rpc";
import { targetFor, type ModelSyncPreferences, type SyncProvider, type SyncTarget } from "../shared/settings";
import { diffModels, summarizeDiff, type ModelDiff } from "./diff";
import { safeErrorMessage } from "./errors";

export interface ModelReadDependencies {
  preferences: ModelSyncPreferences;
  readSource(provider: SyncProvider): Promise<ModelSourceResult>;
  readCurrent(provider: SyncProvider, target: SyncTarget): Promise<PaseoModel[] | undefined>;
  readOwned(provider: SyncProvider, target: SyncTarget): Promise<string[] | undefined>;
}

type PreviewResult = RpcOutput<typeof previewRpc>["results"][number];
type PreparedProvider =
  | { status: "ok"; result: Extract<PreviewResult, { status: "ok" }>; diff: ModelDiff; owned: string[] | undefined }
  | Exclude<PreviewResult, { status: "ok" }>;

/** The single source of provider selection, reads and diff computation for preview and sync. */
export async function prepareProvider(deps: ModelReadDependencies, provider: SyncProvider): Promise<PreparedProvider> {
  if (!deps.preferences[provider]) {
    return { status: "skipped", provider, reason: "已在设置中关闭" };
  }
  if (provider === "claude") {
    return { status: "skipped", provider, reason: "第 4 步实现" };
  }

  let failure = "无法读取模型源";
  try {
    const source = await deps.readSource(provider);
    if (!source.ok) return { status: "error", provider, error: source.error };
    const target = targetFor(deps.preferences, provider);
    failure = `无法读取当前模型配置 (provider "${provider}" target "${target}")`;
    const current = await deps.readCurrent(provider, target);
    failure = "无法读取模型所有权清单";
    const owned = await deps.readOwned(provider, target);
    failure = "无法计算模型差异";
    const diff = diffModels(current, source.models, owned);
    return {
      status: "ok",
      diff,
      owned,
      result: {
        status: "ok",
        provider,
        target,
        sources: source.sources,
        summary: summarizeDiff(diff),
        added: diff.added,
        removed: diff.removed,
        changed: diff.changed,
        unchanged: diff.unchanged,
        kept: diff.kept,
      },
    };
  } catch (error) {
    return { status: "error", provider, error: safeErrorMessage(error, failure) };
  }
}
