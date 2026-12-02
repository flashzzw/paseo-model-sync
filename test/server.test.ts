import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import contribute from "../index.server";
import { withLocalPaseo } from "../server/connection";
import { readClaudeSettingsFile } from "../server/sources/claude";
import { codexSourcePaths, readCodexCatalog, readCodexSource } from "../server/sources/codex";
import { readAntigravitySource } from "../server/sources/antigravity";
import { previewRpc, statusRpc, syncRpc } from "../shared/rpc";
import { modelSyncSettings, type ModelSyncPreferences, type SyncProvider } from "../shared/settings";

const fixture = vi.hoisted(() => process.platform === "win32" ? "C:\\model-sync-fixture" : "/model-sync-fixture");
vi.mock("node:os", async (importOriginal) => ({ ...await importOriginal<typeof import("node:os")>(), homedir: () => fixture }));
vi.mock("../server/connection", () => ({ withLocalPaseo: vi.fn() }));
vi.mock("../server/sources/claude", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../server/sources/claude")>();
  return { ...actual, readClaudeSettingsFile: vi.fn() };
});
vi.mock("../server/sources/codex", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../server/sources/codex")>();
  return { ...actual, codexSourcePaths: vi.fn(), readCodexCatalog: vi.fn(), readCodexSource: vi.fn() };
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

function register(configValue: unknown, preferences: Partial<ModelSyncPreferences> = {}, available: string[] = ["claude", "codex", "antigravity"]) {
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
  const dispose = contribute(server as unknown as PluginServerContext);
  const handler = handlers.get(previewRpc.name);
  if (!handler) throw new Error("Preview handler was not registered");
  const syncHandler = handlers.get(syncRpc.name);
  if (!syncHandler) throw new Error("Sync handler was not registered");
  const config = {
    get: vi.fn().mockResolvedValue({ requestId: "fixture", config: configValue }),
    patch: vi.fn(),
  };
  const providers = { listAvailable: vi.fn().mockResolvedValue({ providers: available.map((provider) => ({ provider, available: true })) }) };
  const context = { paseo: { config, providers } } as unknown as PluginHandlerContext;
  return {
    config,
    settings,
    handlers,
    server,
    dispose,
    context,
    invoke: (provider: SyncProvider = "codex") => handler({ provider }, context),
    invokeAll: () => handler({}, context),
    invokeSync: (provider: SyncProvider = "codex") => syncHandler({ provider }, context),
    status: async () => statusRpc.output.parse(await handlers.get(statusRpc.name)!({}, context)),
  };
}

beforeEach(() => {
  vi.stubEnv("PASEO_HOME", "");
  vi.stubEnv("CLAUDE_CONFIG_DIR", undefined);
  vi.stubEnv("CODEX_HOME", undefined);
  vi.mocked(codexSourcePaths).mockReset().mockResolvedValue([
    join(fixture, ".codex", "config.toml"),
    join(fixture, ".codex", "models_cache.json"),
  ]);
  vi.mocked(readClaudeSettingsFile).mockReset().mockResolvedValue({
    ok: true,
    models: [claudeModel],
    sources: [join(fixture, ".claude", "settings.json")],
  });
  vi.mocked(readCodexSource).mockReset().mockResolvedValue({
    ok: true,
    models: [codexModel],
    sources: [join(fixture, ".codex", "models_cache.json")],
  });
  vi.mocked(readCodexCatalog).mockReset().mockResolvedValue({
    ok: true,
    models: [codexModel],
    sources: [join(fixture, "catalog.json")],
  });
  vi.mocked(readAntigravitySource).mockReset().mockResolvedValue({
    ok: true,
    models: [antigravityModel],
    sources: [join(fixture, ".gemini", "antigravity-cli", "magpie-settings.json")],
  });
});

afterEach(() => vi.unstubAllEnvs());

describe("preview server registration", () => {
  it.each([
    [undefined, join(fixture, ".claude")],
    ["", join(fixture, ".claude")],
    [join(fixture, "custom-claude"), join(fixture, "custom-claude")],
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
    expect(readClaudeSettingsFile).toHaveBeenCalledExactlyOnceWith(join(expected, "settings.json"));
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
    expect(readClaudeSettingsFile).toHaveBeenCalledOnce();
    expect(readCodexSource).toHaveBeenCalledOnce();
    expect(readAntigravitySource).toHaveBeenCalledOnce();
    expect(harness.config.patch).not.toHaveBeenCalled();
  });

  it("resolves an inherited provider config without guessing a directory from its executable", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(fixture, "daemon-claude"));
    const inherited = join(fixture, "inherited-claude");
    const harness = register({ providers: {
      "claude-work": { extends: "claude", label: "Work", env: { CLAUDE_CONFIG_DIR: inherited, ANTHROPIC_API_KEY: "not-for-rpc" } },
      "claude-team": { extends: "claude-work", command: [join(fixture, "launcher.sh")] },
    } }, {}, []);

    expect((await harness.invoke("claude-team")).results[0]).toMatchObject({ provider: "claude-team", status: "ok" });
    expect(readClaudeSettingsFile).toHaveBeenCalledExactlyOnceWith(join(inherited, "settings.json"));
    const status = await harness.status();
    expect(status.providers).toMatchObject([
      { provider: "claude-work", kind: "claude", label: "Work", sourceOrigin: "provider" },
      { provider: "claude-team", kind: "claude", sourceOrigin: "provider", runtime: { sources: [join(inherited, "settings.json")] } },
    ]);
    expect(JSON.stringify(status)).not.toContain("not-for-rpc");
  });

  it("requires an explicit source for an opaque launcher and prefers the saved source file", async () => {
    const config = { providers: { "codex-work": { extends: "codex", command: [join(fixture, "my-launcher.cmd")] } } };
    const unresolved = register(config, { dryRun: false }, []);
    expect((await unresolved.invokeSync("codex-work")).results[0]).toMatchObject({ status: "error", provider: "codex-work" });
    expect(unresolved.config.patch).not.toHaveBeenCalled();

    const catalog = join(fixture, "catalog.json");
    const overridden = register(config, { providers: { "codex-work": { sourcePath: catalog } } }, []);
    expect((await overridden.invoke("codex-work")).results[0]).toMatchObject({ status: "ok", provider: "codex-work" });
    expect(readCodexCatalog).toHaveBeenCalledExactlyOnceWith(catalog);
    expect(readCodexSource).not.toHaveBeenCalled();
    expect((await overridden.status()).providers[0]).toMatchObject({ sourceOrigin: "override", runtime: { sources: [catalog] } });
  });

  it("uses the provider's CODEX_HOME with a configured executable and refuses to guess a named profile", async () => {
    const directory = join(fixture, "Codex personal");
    const executable = join(fixture, "tools", process.platform === "win32" ? "codex.exe" : "codex");
    const key = process.platform === "win32" ? "Codex_Home" : "CODEX_HOME";
    vi.stubEnv("CODEX_HOME", join(fixture, "daemon-codex"));
    const harness = register({ providers: {
      "codex-personal": { extends: "codex", env: { [key]: directory }, command: [executable] },
      "codex-profile": { extends: "codex-personal", command: [executable, "--profile=external"] },
    } }, {}, []);
    expect((await harness.invoke("codex-personal")).results[0]).toMatchObject({ status: "ok" });
    expect(readCodexSource).toHaveBeenCalledExactlyOnceWith(fixture, directory);
    expect((await harness.invoke("codex-profile")).results[0]).toMatchObject({ status: "error" });
    expect(readCodexSource).toHaveBeenCalledOnce();
  });

  it("skips undiscovered and disabled Paseo providers", async () => {
    const harness = register({ providers: { "claude-work": { extends: "claude", enabled: false } } }, { dryRun: false }, []);
    expect((await harness.invokeSync("claude")).results[0]).toMatchObject({ status: "skipped", provider: "claude" });
    expect((await harness.invokeSync("claude-work")).results[0]).toMatchObject({ status: "skipped", provider: "claude-work" });
    expect(readClaudeSettingsFile).not.toHaveBeenCalled();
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

  it("reports source failures without writing", async () => {
    vi.mocked(readCodexSource).mockResolvedValue({ ok: false, error: "source unavailable" });
    const harness = register({});
    expect((await harness.invoke()).results[0]).toEqual({
      status: "error",
      provider: "codex",
      error: "source unavailable",
    });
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
    const result = await harness.status();
    expect(result).toMatchObject({
      dryRun: true,
      autoSync: false,
      settingsError: "同步设置无效，请重新加载或重置设置",
      providers: [
        {
          provider: "claude",
          enabled: false,
          target: "models",
          runtime: { sources: [join(fixture, ".claude", "settings.json")] },
        },
        {
          provider: "codex",
          enabled: false,
          target: "models",
          runtime: {
            sources: [
              join(fixture, ".codex", "config.toml"),
              join(fixture, ".codex", "models_cache.json"),
            ],
          },
        },
        {
          provider: "antigravity",
          enabled: false,
          target: "models",
          runtime: { sources: [join(fixture, ".gemini", "antigravity-cli", "magpie-settings.json")] },
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("secret=bad");
  });
});

describe("sync server registration", () => {
  it("writes two derived providers from separate files to their exact provider IDs", async () => {
    const work = join(fixture, "work");
    const personal = join(fixture, "personal");
    const config = { providers: {
      "claude-work": { extends: "claude", env: { CLAUDE_CONFIG_DIR: work } },
      "claude-personal": { extends: "claude", env: { CLAUDE_CONFIG_DIR: personal } },
    } };
    const harness = register(config, { dryRun: false }, []);
    const secondModel = { id: "personal-model", label: "Personal" };
    vi.mocked(readClaudeSettingsFile).mockResolvedValueOnce({ ok: true, models: [claudeModel], sources: [join(work, "settings.json")] })
      .mockResolvedValueOnce({ ok: true, models: [secondModel], sources: [join(personal, "settings.json")] });
    harness.config.patch.mockImplementation(async (patch: unknown) => ({ config: patch }));

    expect((await harness.invokeSync("claude-work")).results[0]).toMatchObject({ status: "ok", provider: "claude-work", written: true });
    expect((await harness.invokeSync("claude-personal")).results[0]).toMatchObject({ status: "ok", provider: "claude-personal", written: true });
    expect(readClaudeSettingsFile).toHaveBeenNthCalledWith(1, join(work, "settings.json"));
    expect(readClaudeSettingsFile).toHaveBeenNthCalledWith(2, join(personal, "settings.json"));
    expect(harness.config.patch).toHaveBeenNthCalledWith(1, { providers: { "claude-work": { models: [claudeModel], additionalModels: [] } } });
    expect(harness.config.patch).toHaveBeenNthCalledWith(2, { providers: { "claude-personal": { models: [secondModel], additionalModels: [] } } });
  });

  it("cancels an in-flight provider write if its configured source changed", async () => {
    const providerConfig = (directory: string) => ({ providers: { "claude-work": { extends: "claude", env: { CLAUDE_CONFIG_DIR: directory } } } });
    const before = providerConfig(join(fixture, "old"));
    const after = providerConfig(join(fixture, "new"));
    const harness = register(after, { dryRun: false }, []);
    harness.config.get.mockResolvedValueOnce({ config: before });

    expect((await harness.invokeSync("claude-work")).results[0]).toMatchObject({ status: "skipped", provider: "claude-work" });
    expect(readClaudeSettingsFile).toHaveBeenCalledExactlyOnceWith(join(fixture, "old", "settings.json"));
    expect(harness.config.patch).not.toHaveBeenCalled();
  });
  it("syncs Claude through one models and additionalModels replacement patch", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(fixture, "custom-claude"));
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
    expect(readClaudeSettingsFile).toHaveBeenCalledExactlyOnceWith(join(fixture, "custom-claude", "settings.json"));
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
    expect(harness.config.get).toHaveBeenCalledTimes(2);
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
    expect(readClaudeSettingsFile).not.toHaveBeenCalled();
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
      expect(harness.config.get).toHaveBeenCalledTimes(2);
    } finally {
      releasePatch();
    }
    await sync;
    expect((await preview).results[0]).toMatchObject({ status: "ok", unchanged: ["example"] });
    expect(harness.config.get).toHaveBeenCalledTimes(3);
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

it("retries provider discovery promptly if the daemon connection is unavailable at plugin startup", async () => {
  vi.useFakeTimers();
  const local = vi.mocked(withLocalPaseo);
  const harness = register({ providers: { "claude-work": { extends: "claude" } } }, { autoSync: true }, []);
  local.mockRejectedValueOnce(new Error("Daemon still starting"))
    .mockImplementation((_home, work) => work(harness.context.paseo));
  try {
    await vi.advanceTimersByTimeAsync(999);
    expect(local).toHaveBeenCalledTimes(1);
    expect((await harness.status()).providers[0]?.runtime?.phase).toBe("error");
    await vi.advanceTimersByTimeAsync(1);
    expect(local).toHaveBeenCalledTimes(2);
    expect((await harness.status()).providers[0]?.runtime?.phase).toBe("waiting");
  } finally {
    await harness.dispose();
    local.mockReset();
    vi.useRealTimers();
  }
});
