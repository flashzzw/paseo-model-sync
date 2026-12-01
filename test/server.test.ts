import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import contribute from "../index.server";
import { readClaudeSource } from "../server/sources/claude";
import { codexSourcePaths, readCodexSource } from "../server/sources/codex";
import { readAntigravitySource } from "../server/sources/antigravity";
import { previewRpc, statusRpc, syncRpc } from "../shared/rpc";
import { modelSyncSettings, type ModelSyncPreferences, type SyncProvider } from "../shared/settings";

vi.mock("node:os", () => ({ homedir: () => "/fixture" }));
vi.mock("../server/sources/claude", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../server/sources/claude")>();
  return { ...actual, readClaudeSource: vi.fn() };
});
vi.mock("../server/sources/codex", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../server/sources/codex")>();
  return { ...actual, codexSourcePaths: vi.fn(), readCodexSource: vi.fn() };
});
vi.mock("../server/sources/antigravity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../server/sources/antigravity")>();
  return { ...actual, readAntigravitySource: vi.fn() };
});

const claudeModel = { id: "claude-example", label: "Claude Example" };
const codexModel = { id: "example", label: "Example" };
const antigravityModel = { id: "antigravity-example", label: "Antigravity Example" };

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
  contribute(server as unknown as PluginServerContext);
  const handler = handlers.get(previewRpc.name);
  if (!handler) throw new Error("Preview handler was not registered");
  const syncHandler = handlers.get(syncRpc.name);
  if (!syncHandler) throw new Error("Sync handler was not registered");
  const config = {
    get: vi.fn().mockResolvedValue({ requestId: "fixture", config: configValue }),
    patch: vi.fn(),
  };
  const context = { paseo: { config } } as unknown as PluginHandlerContext;
  return {
    config,
    settings,
    handlers,
    server,
    invoke: (provider: SyncProvider = "codex") => handler({ provider }, context),
    invokeAll: () => handler({}, context),
    invokeSync: (provider: SyncProvider = "codex") => syncHandler({ provider }, context),
  };
}

beforeEach(() => {
  vi.stubEnv("PASEO_HOME", "");
  vi.stubEnv("CLAUDE_CONFIG_DIR", undefined);
  vi.mocked(codexSourcePaths).mockReset().mockResolvedValue([
    "/fixture/.codex/config.toml",
    "/fixture/.codex/models_cache.json",
  ]);
  vi.mocked(readClaudeSource).mockReset().mockResolvedValue({
    ok: true,
    models: [claudeModel],
    sources: ["/fixture/.claude/settings.json"],
  });
  vi.mocked(readCodexSource).mockReset().mockResolvedValue({
    ok: true,
    models: [codexModel],
    sources: ["/fixture/.codex/models_cache.json"],
  });
  vi.mocked(readAntigravitySource).mockReset().mockResolvedValue({
    ok: true,
    models: [antigravityModel],
    sources: ["/fixture/.antigravity/models.json"],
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
      results: [{
        status: "ok",
        provider: "claude",
        target: "models",
        added: ["claude-example"],
      }],
    });
    expect(readClaudeSource).toHaveBeenCalledExactlyOnceWith(expected);
    expect(readCodexSource).not.toHaveBeenCalled();
    expect(readAntigravitySource).not.toHaveBeenCalled();
    expect(harness.config.patch).not.toHaveBeenCalled();
  });

  it("previews all three providers when no provider is selected", async () => {
    const harness = register({});
    const result = previewRpc.output.parse(await harness.invokeAll());

    expect(result.results.map((item) => item.provider)).toEqual([
      "claude",
      "codex",
      "antigravity",
    ]);
    expect(readClaudeSource).toHaveBeenCalledOnce();
    expect(readCodexSource).toHaveBeenCalledOnce();
    expect(readAntigravitySource).toHaveBeenCalledOnce();
    expect(harness.config.patch).not.toHaveBeenCalled();
  });

  it("reports legacy additionalModels data without writing during preview", async () => {
    const harness = register({
      providers: {
        codex: {
          models: [codexModel],
          additionalModels: [{ id: "legacy", label: "Legacy Overlay" }],
        },
      },
    });

    const result = await harness.invoke();
    expect(result.results[0]).toMatchObject({
      status: "ok",
      target: "models",
      added: [],
      changed: [],
      removed: ["legacy"],
      unchanged: ["example"],
      kept: [],
      clearsAdditionalModels: true,
    });
    expect(harness.server.registerSettings).toHaveBeenCalledExactlyOnceWith(modelSyncSettings);
    expect(harness.handlers.has(statusRpc.name)).toBe(true);
    expect(harness.config.get).toHaveBeenCalledExactlyOnceWith();
    expect(harness.config.patch).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { providers: {} },
    { providers: { codex: {} } },
  ])("treats a missing models target as undefined: %j", async (config) => {
    const harness = register(config);
    expect((await harness.invoke()).results[0]).toMatchObject({
      status: "ok",
      target: "models",
      added: ["example"],
      removed: [],
      changed: [],
      unchanged: [],
      kept: [],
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
    { providers: { codex: { additionalModels: "invalid" } } },
    { providers: { codex: { additionalModels: [{ id: "missing-label" }] } } },
  ])("reports an invalid current model target as an error: %j", async (config) => {
    const harness = register(config);
    const result = await harness.invoke();
    expect(result.results[0]).toMatchObject({
      status: "error",
      provider: "codex",
    });
    expect(result.results[0]).toEqual(expect.objectContaining({
      error: expect.stringMatching(/codex \/ (models|additionalModels)/),
    }));
    expect(harness.config.patch).not.toHaveBeenCalled();
  });

  it("computes a complete replacement without preserving unmanaged current models", async () => {
    const harness = register({
      providers: { codex: { models: [{ id: "custom", label: "Custom" }] } },
    });
    expect((await harness.invoke()).results[0]).toMatchObject({
      status: "ok",
      added: ["example"],
      removed: ["custom"],
      kept: [],
    });
    expect(harness.config.patch).not.toHaveBeenCalled();
  });

  it("reports source failures without reading config or writing", async () => {
    vi.mocked(readCodexSource).mockResolvedValue({ ok: false, error: "source unavailable" });
    const harness = register({});
    expect((await harness.invoke()).results[0]).toEqual({
      status: "error",
      provider: "codex",
      error: "source unavailable",
    });
    expect(harness.config.get).not.toHaveBeenCalled();
    expect(harness.config.patch).not.toHaveBeenCalled();
  });

  it("rejects invalid settings before reading sources or config", async () => {
    const harness = register({});
    harness.settings.read.mockResolvedValue({
      status: "invalid",
      revision: "fixture",
      error: "bad preferences",
    });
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
  });

  it("reports settingsError in statusRpc with all three providers", async () => {
    const harness = register({});
    harness.settings.read.mockResolvedValue({
      status: "invalid",
      revision: "fixture",
      error: "secret=bad",
    });
    const statusHandler = harness.handlers.get(statusRpc.name)!;
    const result = await statusHandler({}, {} as unknown as PluginHandlerContext);
    expect(statusRpc.output.parse(result)).toMatchObject({
      dryRun: true,
      autoSync: false,
      settingsError: "同步设置无效，请重新加载或重置设置",
      providers: [
        {
          provider: "claude",
          enabled: false,
          target: "models",
          runtime: { sources: ["/fixture/.claude/settings.json"] },
        },
        {
          provider: "codex",
          enabled: false,
          target: "models",
          runtime: {
            sources: [
              "/fixture/.codex/config.toml",
              "/fixture/.codex/models_cache.json",
            ],
          },
        },
        {
          provider: "antigravity",
          enabled: false,
          target: "models",
          runtime: { sources: ["/fixture/.gemini/antigravity-cli/magpie-settings.json"] },
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("secret=bad");
  });
});

describe("sync server registration", () => {
  it("syncs Claude through one models and additionalModels replacement patch", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", "/fixture/custom-claude");
    const harness = register({}, { dryRun: false });
    const expected = {
      providers: {
        claude: { models: [claudeModel], additionalModels: [] },
      },
    };
    harness.config.patch.mockResolvedValue({ requestId: "fixture", config: expected });

    expect(syncRpc.output.parse(await harness.invokeSync("claude"))).toMatchObject({
      dryRun: false,
      results: [{ status: "ok", provider: "claude", target: "models", written: true }],
    });
    expect(readClaudeSource).toHaveBeenCalledExactlyOnceWith("/fixture/custom-claude");
    expect(readCodexSource).not.toHaveBeenCalled();
    expect(readAntigravitySource).not.toHaveBeenCalled();
    expect(harness.config.patch).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it("writes replacement models and clears the overlay in the same Codex patch", async () => {
    const harness = register({
      providers: {
        codex: {
          models: [codexModel],
          additionalModels: [{ id: "legacy", label: "Legacy Overlay" }],
        },
      },
    }, { dryRun: false });
    const expected = {
      providers: {
        codex: { models: [codexModel], additionalModels: [] },
      },
    };
    harness.config.patch.mockResolvedValue({ requestId: "fixture", config: expected });

    const result = await harness.invokeSync();
    expect(syncRpc.output.parse(result)).toMatchObject({
      dryRun: false,
      results: [{
        status: "ok",
        provider: "codex",
        target: "models",
        written: true,
        clearsAdditionalModels: true,
      }],
    });
    expect(harness.config.get).toHaveBeenCalledExactlyOnceWith();
    expect(harness.config.patch).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it("syncs Antigravity through the normal entry", async () => {
    const harness = register({}, { dryRun: false });
    const expected = {
      providers: {
        antigravity: { models: [antigravityModel], additionalModels: [] },
      },
    };
    harness.config.patch.mockResolvedValue({ requestId: "fixture", config: expected });

    expect(syncRpc.output.parse(await harness.invokeSync("antigravity"))).toMatchObject({
      dryRun: false,
      results: [{
        status: "ok",
        provider: "antigravity",
        target: "models",
        added: ["antigravity-example"],
        written: true,
      }],
    });
    expect(readAntigravitySource).toHaveBeenCalledOnce();
    expect(readClaudeSource).not.toHaveBeenCalled();
    expect(readCodexSource).not.toHaveBeenCalled();
    expect(harness.config.patch).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it("reports a read-back mismatch after the replacement write", async () => {
    const harness = register({}, { dryRun: false });
    harness.config.patch.mockResolvedValue({
      requestId: "fixture",
      config: { providers: { codex: { models: [], additionalModels: [] } } },
    });

    expect((await harness.invokeSync()).results[0]).toMatchObject({
      status: "error",
      provider: "codex",
      error: expect.stringContaining("读回校验不一致"),
    });
    expect(harness.config.patch).toHaveBeenCalledOnce();
  });

  it("queues a preview RPC behind an in-flight sync RPC", async () => {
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
      dryRun: true,
      results: [{ status: "ok", written: false, added: ["example"] }],
    });
    expect(harness.config.patch).not.toHaveBeenCalled();
  });
});
