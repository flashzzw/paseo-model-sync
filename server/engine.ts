import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { ModelSourceResult, PaseoModel } from "../shared/model";
import type { PreviewProviderResult, previewRpc, syncRpc } from "../shared/rpc";
import { SYNC_PROVIDERS, type ModelSyncPreferences, type SyncProvider } from "../shared/settings";
import { readCurrentModels, type CurrentModelsConfig } from "./current";
import { diffModels, sameModels, summarizeDiff } from "./diff";
import { safeErrorMessage } from "./errors";

export interface PreviewDependencies {
  preferences: ModelSyncPreferences;
  providers?: ReadonlyMap<SyncProvider, { enabled: boolean }>;
  readSource(provider: SyncProvider): Promise<ModelSourceResult>;
  readConfig(): Promise<CurrentModelsConfig>;
}

export type ModelsConfigPatch = {
  providers: Record<SyncProvider, { models: PaseoModel[]; additionalModels: PaseoModel[] }>;
};

export interface SyncDependencies extends PreviewDependencies {
  patchConfig(patch: ModelsConfigPatch): Promise<CurrentModelsConfig>;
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
  | { status: "ok"; result: Extract<PreviewProviderResult, { status: "ok" }>; models: PaseoModel[]; needsWrite: boolean }
  | Exclude<PreviewProviderResult, { status: "ok" }>;

async function prepareProvider(deps: PreviewDependencies, provider: SyncProvider): Promise<PreparedProvider> {
  const kind = SYNC_PROVIDERS.find((id) => id === provider);
  const enabled = deps.providers
    ? deps.providers.get(provider)?.enabled
    : kind && deps.preferences[kind];
  if (enabled === undefined) return { status: "skipped", provider, reason: "本机 Paseo 未接入可同步的 provider" };
  if (!enabled) return { status: "skipped", provider, reason: "已在设置中停用" };
  let failure = "无法读取本地模型源";
  try {
    const source = await deps.readSource(provider);
    if (!source.ok) return { status: "error", provider, error: source.error };
    failure = `无法读取 Paseo 当前模型配置（${provider} / models）`;
    const config = await deps.readConfig();
    const current = readCurrentModels(config, provider, "models");
    const additional = readCurrentModels(config, provider, "additionalModels") ?? [];
    const diff = diffModels(current, source.models, additional);
    const { next, changes, reordered, ...counts } = diff;
    return {
      status: "ok",
      models: next,
      needsWrite: !sameModels(current ?? [], next) || additional.length > 0,
      result: {
        status: "ok", provider, target: "models", sources: source.sources,
        summary: summarizeDiff(diff), ...counts, models: changes,
        ...(reordered ? { reordered } : {}),
        ...(additional.length ? { clearsAdditionalModels: true } : {}),
      },
    };
  } catch (error) {
    return { status: "error", provider, error: safeErrorMessage(error, failure) };
  }
}

export async function buildPreview(deps: PreviewDependencies, input: RpcInput<typeof previewRpc>): Promise<RpcOutput<typeof previewRpc>> {
  const results: PreviewProviderResult[] = [];
  for (const provider of input.provider ? [input.provider] : deps.providers?.keys() ?? SYNC_PROVIDERS) {
    const prepared = await prepareProvider(deps, provider);
    results.push(prepared.status === "ok" ? prepared.result : prepared);
  }
  return { dryRun: true, results };
}

export async function executeSync(deps: SyncDependencies, input: RpcInput<typeof syncRpc>): Promise<RpcOutput<typeof syncRpc>> {
  const results: RpcOutput<typeof syncRpc>["results"] = [];
  for (const provider of input.provider ? [input.provider] : deps.providers?.keys() ?? SYNC_PROVIDERS) {
    const prepared = await prepareProvider(deps, provider);
    if (prepared.status !== "ok") {
      results.push(prepared);
      continue;
    }
    const { models, result, needsWrite } = prepared;
    if (deps.preferences.dryRun || !needsWrite) {
      results.push({ ...result, written: false });
      continue;
    }
    let failure = "无法写入 Paseo 模型配置";
    try {
      if (deps.canWrite && !await deps.canWrite(provider)) {
        results.push({ status: "skipped", provider, reason: "设置或源文件已变更，已取消本次同步" });
        continue;
      }
      // A leftover additionalModels array would override the replacement, even on the first sync.
      const config = await deps.patchConfig({ providers: { [provider]: { models, additionalModels: [] } } });
      failure = "配置已写入，但读回校验不一致";
      const readBack = readCurrentModels(config, provider, "models");
      const overlay = readCurrentModels(config, provider, "additionalModels");
      if (!sameModels(readBack, models) || overlay?.length) {
        results.push({ status: "error", provider, error: failure });
      } else {
        results.push({ ...result, written: true });
      }
    } catch {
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
