import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { ModelSourceResult, PaseoModel } from "../shared/model";
import type { PreviewProviderResult, previewRpc, syncRpc } from "../shared/rpc";
import { SYNC_PROVIDERS, targetFor, type ModelSyncPreferences, type SyncProvider, type SyncTarget } from "../shared/settings";
import { readCurrentModels, type CurrentModelsConfig } from "./current";
import { diffModels, hasChanges, ownedAfterSync, sameModels, summarizeDiff, type ModelDiff } from "./diff";
import { safeErrorMessage } from "./errors";
import type { OwnershipStore } from "./ownership";

export interface ModelReadDependencies {
  preferences: ModelSyncPreferences;
  readSource(provider: SyncProvider): Promise<ModelSourceResult>;
  readCurrent(provider: SyncProvider, target: SyncTarget): Promise<PaseoModel[] | undefined>;
  readOwned(provider: SyncProvider, target: SyncTarget): Promise<string[] | undefined>;
}

export type PreviewDependencies = ModelReadDependencies;

export type ModelsConfigPatch = {
  providers: Partial<Record<SyncProvider, Partial<Record<SyncTarget, PaseoModel[]>>>>;
};

export interface SyncDependencies extends Pick<ModelReadDependencies, "preferences" | "readSource"> {
  readConfig(): Promise<CurrentModelsConfig>;
  patchConfig(patch: ModelsConfigPatch): Promise<CurrentModelsConfig>;
  ownership: OwnershipStore;
  /** Recheck settings/source generation at the write boundary for queued background work. */
  canWrite?: (provider: SyncProvider) => Promise<boolean>;
}

export interface OperationQueue {
  run<T>(work: () => Promise<T>): Promise<T>;
}

/**
 * Serializes preview and sync operations so preview never observes a half-finished write
 * and failures never poison subsequent runs.
 */
export function createOperationQueue(): OperationQueue {
  let pending: Promise<void> = Promise.resolve();
  return {
    run<T>(work: () => Promise<T>): Promise<T> {
      const next = pending.then(work);
      pending = next.then(() => undefined, () => undefined);
      return next;
    },
  };
}

const defaultQueue = createOperationQueue();

export function serialized<T>(work: () => Promise<T>): Promise<T> {
  return defaultQueue.run(work);
}

type PreparedProvider =
  | { status: "ok"; result: Extract<PreviewProviderResult, { status: "ok" }>; diff: ModelDiff; owned: string[] | undefined }
  | Exclude<PreviewProviderResult, { status: "ok" }>;

/** The single source of provider selection, reads and diff computation for preview and sync. */
export async function prepareProvider(
  deps: ModelReadDependencies,
  provider: SyncProvider,
): Promise<PreparedProvider> {
  if (!deps.preferences[provider]) {
    return { status: "skipped", provider, reason: "已在设置中停用" };
  }

  let failure = "无法读取本地模型源";
  try {
    const source = await deps.readSource(provider);
    if (!source.ok) return { status: "error", provider, error: source.error };

    const target = targetFor(deps.preferences, provider);
    failure = `无法读取 Paseo 当前模型配置（${provider} / ${target}）`;
    const current = await deps.readCurrent(provider, target);

    failure = "无法读取同步记录文件";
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

export async function buildPreview(
  deps: PreviewDependencies,
  input: RpcInput<typeof previewRpc>,
): Promise<RpcOutput<typeof previewRpc>> {
  const providers = input.provider ? [input.provider] : SYNC_PROVIDERS;
  const results: RpcOutput<typeof previewRpc>["results"] = [];

  for (const provider of providers) {
    const prepared = await prepareProvider(deps, provider);
    results.push(prepared.status === "ok" ? prepared.result : prepared);
  }

  return { dryRun: true, results };
}

function sameOwned(previous: readonly string[] | undefined, next: readonly string[]): boolean {
  if (previous === undefined) return false;
  const ids = new Set(previous);
  return ids.size === next.length && next.every((id) => ids.has(id));
}

/** Unqueued sync implementation; callers should serialize through an OperationQueue. */
export async function executeSync(
  deps: SyncDependencies,
  input: RpcInput<typeof syncRpc>,
): Promise<RpcOutput<typeof syncRpc>> {
  const providers = input.provider ? [input.provider] : SYNC_PROVIDERS;
  const results: RpcOutput<typeof syncRpc>["results"] = [];

  for (const provider of providers) {
    const prepared = await prepareProvider({
      preferences: deps.preferences,
      readSource: (selected) => deps.readSource(selected),
      readCurrent: async (selected, target) => readCurrentModels(await deps.readConfig(), selected, target),
      readOwned: (selected, target) => deps.ownership.read(selected, target),
    }, provider);

    if (prepared.status !== "ok") {
      results.push(prepared);
      continue;
    }

    const { diff, owned, result } = prepared;
    const nextOwned = ownedAfterSync(diff);
    let failure = "无法更新同步记录文件";
    try {
      if (deps.canWrite && !await deps.canWrite(provider)) {
        results.push({ status: "skipped", provider, reason: "设置或源文件已变更，已取消本次同步" });
      } else if (deps.preferences.dryRun) {
        // Dry run writes nothing at all, not even an ownership repair.
        results.push({ ...result, written: false });
      } else if (!hasChanges(diff)) {
        // Bootstrap/correct ownership even when an already-equal config needs no patch.
        if (!sameOwned(owned, nextOwned)) await deps.ownership.write(provider, result.target, nextOwned);
        results.push({ ...result, written: false });
      } else {
        // Two-phase ownership: before patching, claim every source id (plus what we already owned).
        // If the final ownership write fails after the patch, the file still covers everything the
        // plugin wrote, so a later sync removes those ids instead of mistaking them for manual
        // entries. Claiming an id the patch never wrote is harmless: removal only touches ids that
        // are present in the current config. Manual (kept) ids are never claimed.
        const intent = [...new Set([...(owned ?? []), ...nextOwned])];
        if (!sameOwned(owned, intent)) await deps.ownership.write(provider, result.target, intent);
        if (deps.canWrite && !await deps.canWrite(provider)) {
          results.push({ status: "skipped", provider, reason: "设置或源文件已变更，已取消本次同步" });
          continue;
        }
        failure = "无法写入 Paseo 模型配置";
        const config = await deps.patchConfig({ providers: { [provider]: { [result.target]: diff.next } } });
        failure = "配置已写入，但读回校验不一致";
        const readBack = readCurrentModels(config, provider, result.target);
        if (!sameModels(readBack, diff.next)) {
          results.push({ status: "error", provider, error: failure });
          continue;
        }
        failure = "配置已写入，但更新同步记录文件失败";
        await deps.ownership.write(provider, result.target, nextOwned);
        results.push({ ...result, written: true });
      }
    } catch {
      // SDK/FS errors may quote arbitrary config values; report only the failed operation.
      results.push({ status: "error", provider, error: failure });
    }
  }

  return { dryRun: deps.preferences.dryRun, results };
}

export function runSync(
  deps: SyncDependencies | (() => Promise<SyncDependencies>),
  input: RpcInput<typeof syncRpc>,
  queue: OperationQueue = defaultQueue,
): Promise<RpcOutput<typeof syncRpc>> {
  return queue.run(async () => executeSync(typeof deps === "function" ? await deps() : deps, input));
}
