import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { previewRpc } from "../shared/rpc";
import { SYNC_PROVIDERS } from "../shared/settings";
import { prepareProvider, type ModelReadDependencies } from "./prepare";

export type PreviewDependencies = ModelReadDependencies;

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
