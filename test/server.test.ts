import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import contribute from "../index.server";
import { createOwnershipStore, type OwnershipStore } from "../server/ownership";
import { readClaudeSource } from "../server/sources/claude";
import { readCodexSource } from "../server/sources/codex";
import { previewRpc, statusRpc, syncRpc } from "../shared/rpc";
import { modelSyncSettings, type ModelSyncPreferences, type SyncProvider } from "../shared/settings";

vi.mock("node:os", () => ({ homedir: () => "/fixture" }));
vi.mock("../server/sources/claude", () => ({ readClaudeSource: vi.fn() }));
vi.mock("../server/sources/codex", () => ({ readCodexSource: vi.fn() }));
vi.mock("../server/ownership", () => ({ createOwnershipStore: vi.fn() }));

const ownership = {
  read: vi.fn<OwnershipStore["read"]>(),
  write: vi.fn<OwnershipStore["write"]>(),
};

type PreviewHandler = (
  input: RpcInput<typeof previewRpc>,
  context: PluginHandlerContext,
) => Promise<RpcOutput<typeof previewRpc> | RpcOutput<typeof syncRpc>>;

function register(configValue: unknown, preferences: Partial<ModelSyncPreferences> = {}) {
  const handlers = new Map<string, PreviewHandler>();
  const settings = {
    subscribe: vi.fn(() => vi.fn()),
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
  // This harness supplies only the host surfaces used by the entry and its model handlers.
  contribute(server as unknown as PluginServerContext);
  const handler = handlers.get(previewRpc.name);
  if (!handler) throw new Error("Preview handler was not registered");
  const syncHandler = handlers.get(syncRpc.name);
  if (!syncHandler) throw new Error("Sync handler was not registered");
  const config = {
    get: vi.fn().mockResolvedValue({ requestId: "fixture", config: configValue }),
    patch: vi.fn(),
  };
  return {
    config,
    settings,
    handlers,
    server,
    invoke: (provider: SyncProvider = "codex") => handler({ provider }, { paseo: { config } } as unknown as PluginHandlerContext),
    invokeSync: (provider: SyncProvider = "codex") => syncHandler({ provider }, { paseo: { config } } as unknown as PluginHandlerContext),
  };
}

beforeEach(() => {
  vi.stubEnv("PASEO_HOME", "");
  vi.stubEnv("CLAUDE_CONFIG_DIR", undefined);
  vi.mocked(createOwnershipStore).mockReset().mockReturnValue(ownership);
  ownership.read.mockReset().mockResolvedValue(undefined);
  ownership.write.mockReset().mockResolvedValue(undefined);
  vi.mocked(readClaudeSource).mockReset().mockResolvedValue({
    ok: true,
    models: [{ id: "claude-example", label: "Claude Example" }],
    sources: ["/fixture/.claude/settings.json"],
  });
  vi.mocked(readCodexSource).mockReset().mockResolvedValue({
    ok: true,
    models: [{ id: "example", label: "Example" }],
    sources: ["/fixture/.codex/models_cache.json"],
  });
});

afterEach(() => vi.unstubAllEnvs());

describe("preview server registration", () => {
  it.each([
    [undefined, "/fixture/.claude"],
    ["", "/fixture/.claude"],
    ["/fixture/custom-claude", "/fixture/custom-claude"],
  ])("reads Claude from its configured directory: %s", async (value, expected) => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", value);
    const harness = register({});
    const result = await harness.invoke("claude");
    expect(previewRpc.output.parse(result)).toMatchObject({
      dryRun: true,
      results: [{ status: "ok", provider: "claude", target: "additionalModels", added: ["claude-example"] }],
    });
    expect(readClaudeSource).toHaveBeenCalledExactlyOnceWith(expected);
    expect(readCodexSource).not.toHaveBeenCalled();
    expect(ownership.read).toHaveBeenCalledExactlyOnceWith("claude", "additionalModels");
    expect(harness.config.patch).not.toHaveBeenCalled();
    expect(ownership.write).not.toHaveBeenCalled();
  });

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
      error: expect.stringMatching(/codex \/ models/),
    }));
    expect(harness.config.patch).not.toHaveBeenCalled();
  });

  it("retains unmatched current models before ownership has been established", async () => {
    const harness = register({ providers: { codex: { models: [{ id: "custom", label: "Custom" }] } } });
    expect((await harness.invoke()).results[0]).toMatchObject({ status: "ok", removed: [], kept: ["custom"] });
    expect(harness.config.patch).not.toHaveBeenCalled();
  });

  it("rejects invalid settings before reading sources or config", async () => {
    const harness = register({});
    harness.settings.read.mockResolvedValue({ status: "invalid", revision: "fixture", error: "bad preferences" });
    await expect(harness.invoke()).rejects.toThrow(/^同步设置无效，请重新加载或重置设置$/);
    expect(readCodexSource).not.toHaveBeenCalled();
    expect(harness.config.get).not.toHaveBeenCalled();
    expect(harness.config.patch).not.toHaveBeenCalled();
  });

  it("does not expose settings backend exceptions", async () => {
    const harness = register({});
    harness.settings.read.mockRejectedValue(new Error("credential=fixture-secret"));
    await expect(harness.invokeSync()).rejects.toThrow(/^同步设置无效，请重新加载或重置设置$/);
    expect(harness.config.patch).not.toHaveBeenCalled();
    expect(ownership.write).not.toHaveBeenCalled();
  });

  it("reports settingsError in statusRpc instead of rejecting when settings are invalid", async () => {
    const harness = register({});
    harness.settings.read.mockResolvedValue({ status: "invalid", revision: "fixture", error: "secret=bad" });
    const statusHandler = harness.handlers.get(statusRpc.name)!;
    const result = await statusHandler({}, {} as unknown as PluginHandlerContext);
    expect(statusRpc.output.parse(result)).toMatchObject({
      dryRun: true,
      autoSync: false,
      settingsError: "同步设置无效，请重新加载或重置设置",
      providers: [
        { provider: "claude", enabled: false, target: "additionalModels" },
        { provider: "codex", enabled: false, target: "models" },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("secret=bad");
  });

  it("previews removals from the stored provider and target ownership without writing", async () => {
    ownership.read.mockResolvedValue(["old"]);
    const harness = register({ providers: { codex: { additionalModels: [
      { id: "old", label: "Old" }, { id: "manual", label: "Manual" },
    ] } } }, { codexTarget: "additionalModels" });
    expect((await harness.invoke()).results[0]).toMatchObject({
      status: "ok", target: "additionalModels", removed: ["old"], kept: ["manual"],
    });
    expect(ownership.read).toHaveBeenCalledExactlyOnceWith("codex", "additionalModels");
    expect(ownership.write).not.toHaveBeenCalled();
    expect(harness.config.patch).not.toHaveBeenCalled();
  });

  it.each([
    ["", "/fixture/.paseo/plugin-data/model-sync"],
    ["/fixture/custom-paseo", "/fixture/custom-paseo/plugin-data/model-sync"],
  ])("locates ownership under the configured Paseo home: %s", (home, directory) => {
    vi.stubEnv("PASEO_HOME", home);
    register({});
    expect(createOwnershipStore).toHaveBeenCalledExactlyOnceWith(directory);
  });
});

describe("sync server registration", () => {
  it.each(["additionalModels", "models"] as const)("syncs Claude through the SDK into %s", async (target) => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", "/fixture/custom-claude");
    const harness = register({}, { claudeTarget: target, dryRun: false });
    const expected = { providers: { claude: { [target]: [{ id: "claude-example", label: "Claude Example" }] } } };
    harness.config.patch.mockResolvedValue({ requestId: "fixture", config: expected });
    expect(syncRpc.output.parse(await harness.invokeSync("claude"))).toMatchObject({
      dryRun: false, results: [{ status: "ok", provider: "claude", target, written: true }],
    });
    expect(readClaudeSource).toHaveBeenCalledExactlyOnceWith("/fixture/custom-claude");
    expect(readCodexSource).not.toHaveBeenCalled();
    expect(harness.config.patch).toHaveBeenCalledExactlyOnceWith(expected);
    expect(ownership.write.mock.calls).toEqual([
      ["claude", target, ["claude-example"]], ["claude", target, ["claude-example"]],
    ]);
  });

  it("writes through the SDK patch and validates its returned config", async () => {
    const harness = register({ providers: { codex: { models: [{ id: "manual", label: "Manual" }] } } }, { dryRun: false });
    const expected = { providers: { codex: { models: [
      { id: "manual", label: "Manual" }, { id: "example", label: "Example" },
    ] } } };
    harness.config.patch.mockResolvedValue({ requestId: "fixture", config: expected });
    const result = await harness.invokeSync();
    expect(syncRpc.output.parse(result)).toMatchObject({ dryRun: false, results: [{ status: "ok", written: true }] });
    expect(harness.config.get).toHaveBeenCalledExactlyOnceWith();
    expect(harness.config.patch).toHaveBeenCalledExactlyOnceWith(expected);
    // Pre-patch claim plus final record; both list only the source id, never the manual entry.
    expect(ownership.write.mock.calls).toEqual([
      ["codex", "models", ["example"]],
      ["codex", "models", ["example"]],
    ]);
  });

  it("queues a preview RPC behind an in-flight sync RPC", async () => {
    // Sol review P2, at the entry: the preview handler itself must join the sync queue.
    const harness = register({}, { dryRun: false });
    let releasePatch!: () => void;
    let markStarted!: () => void;
    const blocked = new Promise<void>((resolve) => { releasePatch = resolve; });
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    harness.config.patch.mockImplementation(async (patch: unknown) => {
      markStarted();
      await blocked;
      harness.config.get.mockResolvedValue({ requestId: "fixture", config: patch });
      return { requestId: "fixture", config: patch };
    });

    const sync = harness.invokeSync();
    await started;
    const preview = harness.invoke();
    try {
      for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
      // Only the sync's own read so far; the preview has not touched config yet.
      expect(harness.config.get).toHaveBeenCalledOnce();
    } finally {
      releasePatch();
    }
    await sync;
    expect((await preview).results[0]).toMatchObject({ status: "ok", unchanged: ["example"] });
    expect(harness.config.get).toHaveBeenCalledTimes(2);
  });

  it("honors the default dry-run setting through the RPC handler", async () => {
    const harness = register({});
    expect(syncRpc.output.parse(await harness.invokeSync())).toMatchObject({
      dryRun: true, results: [{ status: "ok", written: false, added: ["example"] }],
    });
    expect(harness.config.patch).not.toHaveBeenCalled();
    expect(ownership.write).not.toHaveBeenCalled();
  });
});
