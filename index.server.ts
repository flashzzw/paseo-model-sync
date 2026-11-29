import type { PluginServerContext } from "@getpaseo/plugin/server";
import { homedir } from "node:os";
import { previewRpc, statusRpc } from "./shared/rpc";
import { modelSyncSettings } from "./shared/settings";
import { readCurrentModels } from "./server/current";
import { buildPreview } from "./server/preview";
import { readCodexSource } from "./server/sources/codex";
import { buildStatus } from "./server/status";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(modelSyncSettings);

  server.handle(statusRpc, async () => {
    const state = await settings.read();
    if (state.status !== "ready") {
      throw new Error(`model-sync settings are invalid: ${state.error}`);
    }
    return buildStatus(state.values);
  });

  server.handle(previewRpc, async (input, { paseo }) => {
    const state = await settings.read();
    if (state.status !== "ready") {
      throw new Error(`model-sync settings are invalid: ${state.error}`);
    }
    return buildPreview({
      preferences: state.values,
      readSource: (provider) => provider === "codex"
        ? readCodexSource(homedir())
        : Promise.resolve({ ok: false, error: "第 4 步实现" }),
      readCurrent: async (provider, target) => {
        const { config } = await paseo.config.get();
        return readCurrentModels(config, provider, target);
      },
      readOwned: async () => undefined,
    }, input);
  });

  return () => {};
}
