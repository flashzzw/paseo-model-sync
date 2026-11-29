import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { ModelSourceResult, PaseoModel } from "../shared/model";
import type { previewRpc } from "../shared/rpc";
import {
  SYNC_PROVIDERS,
  targetFor,
  type ModelSyncPreferences,
  type SyncProvider,
  type SyncTarget,
} from "../shared/settings";
import { diffModels, summarizeDiff } from "./diff";

export interface PreviewDependencies {
  readSource(provider: SyncProvider): Promise<ModelSourceResult>;
  readCurrent(provider: SyncProvider, target: SyncTarget): Promise<PaseoModel[] | undefined>;
  readOwned(provider: SyncProvider): Promise<string[] | undefined>;
  preferences: ModelSyncPreferences;
}

export async function buildPreview(
  deps: PreviewDependencies,
  input: RpcInput<typeof previewRpc>,
): Promise<RpcOutput<typeof previewRpc>> {
  const providers = input.provider ? [input.provider] : SYNC_PROVIDERS;
  const results: RpcOutput<typeof previewRpc>["results"] = [];

  for (const provider of providers) {
    if (!deps.preferences[provider]) {
      results.push({ status: "skipped", provider, reason: "已在设置中关闭" });
      continue;
    }
    if (provider === "claude") {
      results.push({ status: "skipped", provider, reason: "第 4 步实现" });
      continue;
    }

    try {
      const source = await deps.readSource(provider);
      if (!source.ok) {
        results.push({ status: "error", provider, error: source.error });
        continue;
      }
      const target = targetFor(deps.preferences, provider);
      const [current, owned] = await Promise.all([
        deps.readCurrent(provider, target),
        deps.readOwned(provider),
      ]);
      const diff = diffModels(current, source.models, owned);
      results.push({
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
      });
    } catch (error) {
      results.push({
        status: "error",
        provider,
        error: error instanceof Error ? error.message : "无法构建模型预览",
      });
    }
  }

  return { dryRun: true, results };
}
