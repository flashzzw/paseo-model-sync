import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PaseoModel } from "../shared/model";
import type { syncRpc } from "../shared/rpc";
import { SYNC_PROVIDERS, type SyncProvider, type SyncTarget } from "../shared/settings";
import { readCurrentModels, type CurrentModelsConfig } from "./current";
import { hasChanges, ownedAfterSync, sameModels } from "./diff";
import type { OwnershipStore } from "./ownership";
import { prepareProvider, type ModelReadDependencies } from "./prepare";

export type ModelsConfigPatch = {
  providers: Partial<Record<SyncProvider, Partial<Record<SyncTarget, PaseoModel[]>>>>;
};

export interface SyncDependencies extends Pick<ModelReadDependencies, "preferences" | "readSource"> {
  readConfig(): Promise<CurrentModelsConfig>;
  patchConfig(patch: ModelsConfigPatch): Promise<CurrentModelsConfig>;
  ownership: OwnershipStore;
  /** Recheck settings/source generation at the write boundary for queued background work. */
  canWrite?: (provider: SyncProvider) => Promise<boolean>;
  now?: () => Date;
}

function sameOwned(previous: readonly string[] | undefined, next: readonly string[]): boolean {
  if (previous === undefined) return false;
  const ids = new Set(previous);
  return ids.size === next.length && next.every((id) => ids.has(id));
}

async function syncProviders(deps: SyncDependencies, input: RpcInput<typeof syncRpc>): Promise<RpcOutput<typeof syncRpc>> {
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
    const nextOwned = ownedAfterSync(diff, owned);
    let failure = "无法更新模型所有权清单";
    try {
      if (deps.canWrite && !await deps.canWrite(provider)) {
        results.push({ status: "skipped", provider, reason: "设置或源文件已变化，已取消本次同步" });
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
          results.push({ status: "skipped", provider, reason: "设置或源文件已变化，已取消本次同步" });
          continue;
        }
        failure = "无法写入 Paseo 模型配置";
        const config = await deps.patchConfig({ providers: { [provider]: { [result.target]: diff.next } } });
        failure = "已写入但读回不一致";
        const readBack = readCurrentModels(config, provider, result.target);
        if (!sameModels(readBack, diff.next)) {
          results.push({ status: "error", provider, error: failure });
          continue;
        }
        failure = "已写入配置，但无法更新模型所有权清单";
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

// Preview and sync share one queue, so a preview never reads config and ownership from opposite
// sides of a sync. Failures must not poison subsequent runs.
let pending: Promise<void> = Promise.resolve();

export function serialized<T>(work: () => Promise<T>): Promise<T> {
  const run = pending.then(work);
  pending = run.then(() => undefined, () => undefined);
  return run;
}

export function runSync(deps: SyncDependencies | (() => Promise<SyncDependencies>), input: RpcInput<typeof syncRpc>): Promise<RpcOutput<typeof syncRpc>> {
  return serialized(async () => syncProviders(typeof deps === "function" ? await deps() : deps, input));
}
