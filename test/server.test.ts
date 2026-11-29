import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import contribute from "../index.server";
import { readCodexSource } from "../server/sources/codex";
import { previewRpc, statusRpc } from "../shared/rpc";
import { modelSyncSettings, type ModelSyncPreferences } from "../shared/settings";

vi.mock("node:os", () => ({ homedir: () => "/fixture" }));
vi.mock("../server/sources/codex", () => ({ readCodexSource: vi.fn() }));

type PreviewHandler = (
  input: RpcInput<typeof previewRpc>,
  context: PluginHandlerContext,
) => Promise<RpcOutput<typeof previewRpc>>;

function register(configValue: unknown, preferences: Partial<ModelSyncPreferences> = {}) {
  const handlers = new Map<string, PreviewHandler>();
  const settings = {
    read: vi.fn().mockResolvedValue({
      status: "ready",
      revision: "fixture",
      values: modelSyncSettings.schema.parse(preferences),
    }),
  };
  const server = {
    registerSettings: vi.fn(() => settings),
    handle: (contract: { name: string }, handler: PreviewHandler) => {
      handlers.set(contract.name, handler);
    },
  };
  // This harness supplies only the host surfaces used by the entry and its preview handler.
  contribute(server as unknown as PluginServerContext);
  const handler = handlers.get(previewRpc.name);
  if (!handler) throw new Error("Preview handler was not registered");
  const config = {
    get: vi.fn().mockResolvedValue({ requestId: "fixture", config: configValue }),
    patch: vi.fn(),
  };
  return {
    config,
    settings,
    handlers,
    server,
    invoke: () => handler({ provider: "codex" }, { paseo: { config } } as unknown as PluginHandlerContext),
  };
}

beforeEach(() => {
  vi.mocked(readCodexSource).mockReset().mockResolvedValue({
    ok: true,
    models: [{ id: "example", label: "Example" }],
    sources: ["/fixture/.codex/models_cache.json"],
  });
});

describe("preview server registration", () => {
  it.each(["models", "additionalModels"] as const)("reads the configured %s target from the handler context", async (target) => {
    const otherTarget = target === "models" ? "additionalModels" : "models";
    const harness = register({ providers: { codex: {
      [target]: [{ id: "example", label: "Example" }],
      [otherTarget]: [{ id: "decoy", label: "Wrong target" }],
    } } }, { codexTarget: target, dryRun: false });

    const result = await harness.invoke();
    expect(result.dryRun).toBe(true);
    expect(result.results[0]).toMatchObject({
      status: "ok", target, added: [], changed: [], unchanged: ["example"], kept: [],
    });
    expect(harness.server.registerSettings).toHaveBeenCalledExactlyOnceWith(modelSyncSettings);
    expect(harness.handlers.has(statusRpc.name)).toBe(true);
    expect(readCodexSource).toHaveBeenCalledExactlyOnceWith("/fixture");
    expect(harness.config.get).toHaveBeenCalledExactlyOnceWith();
    expect(harness.config.patch).not.toHaveBeenCalled();
    expect(previewRpc.output.safeParse(result).success).toBe(true);
  });

  it.each([
    {},
    { providers: {} },
    { providers: { codex: {} } },
  ])("treats a missing configured models target as undefined: %j", async (config) => {
    const harness = register(config);
    expect((await harness.invoke()).results[0]).toMatchObject({
      status: "ok", added: ["example"], removed: [], changed: [], unchanged: [], kept: [],
    });
    expect(harness.config.patch).not.toHaveBeenCalled();
  });

  it.each([
    { providers: { codex: { models: "invalid" } } },
    { providers: { codex: { models: [{ id: "missing-label" }] } } },
    { providers: { codex: { models: [
      { id: "manual", label: "Manual" },
      { id: "broken" },
    ] } } },
  ])("reports an invalid configured models target as an error: %j", async (config) => {
    const harness = register(config);
    const result = await harness.invoke();
    expect(result.results[0]).toMatchObject({
      status: "error",
      provider: "codex",
    });
    expect(result.results[0]).toEqual(expect.objectContaining({
      error: expect.stringMatching(/provider "codex".*target "models"/),
    }));
    expect(harness.config.patch).not.toHaveBeenCalled();
  });

  it("retains unmatched current models while ownership is not yet implemented", async () => {
    const harness = register({ providers: { codex: { models: [{ id: "custom", label: "Custom" }] } } });
    expect((await harness.invoke()).results[0]).toMatchObject({ status: "ok", removed: [], kept: ["custom"] });
    expect(harness.config.patch).not.toHaveBeenCalled();
  });

  it("rejects invalid settings before reading sources or config", async () => {
    const harness = register({});
    harness.settings.read.mockResolvedValue({ status: "invalid", revision: "fixture", error: "bad preferences" });
    await expect(harness.invoke()).rejects.toThrow("model-sync settings are invalid: bad preferences");
    expect(readCodexSource).not.toHaveBeenCalled();
    expect(harness.config.get).not.toHaveBeenCalled();
    expect(harness.config.patch).not.toHaveBeenCalled();
  });
});
