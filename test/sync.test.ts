import { describe, expect, it, vi } from "vitest";
import {
  createOperationQueue,
  runSync,
  type SyncDependencies,
} from "../server/engine";
import { syncRpc } from "../shared/rpc";
import { modelSyncSettings } from "../shared/settings";

function dependencies() {
  return {
    preferences: modelSyncSettings.schema.parse({ dryRun: false }),
    readSource: vi.fn<SyncDependencies["readSource"]>().mockResolvedValue({
      ok: true,
      models: [{ id: "example", label: "Example" }],
      sources: ["/fixture/.codex/models_cache.json"],
    }),
    readConfig: vi.fn<SyncDependencies["readConfig"]>().mockResolvedValue({}),
    patchConfig: vi.fn<SyncDependencies["patchConfig"]>().mockImplementation(async (patch) => patch),
  };
}

describe("runSync", () => {
  it("resolves dependencies after earlier queued work and uses the latest dry-run setting", async () => {
    const deps = dependencies();
    const queue = createOperationQueue();
    let release!: () => void;
    const hold = queue.run(() => new Promise<void>((resolve) => { release = resolve; }));
    await Promise.resolve();
    const resolveDependencies = vi.fn(async () => deps);

    const sync = runSync(resolveDependencies, { provider: "codex" }, queue);
    expect(resolveDependencies).not.toHaveBeenCalled();
    deps.preferences.dryRun = true;
    release();
    await hold;

    expect((await sync).dryRun).toBe(true);
    expect(deps.patchConfig).not.toHaveBeenCalled();
  });

  it("honors the write guard before patching", async () => {
    const deps = dependencies();
    const canWrite = vi.fn(async () => false);
    const result = await runSync(
      { ...deps, canWrite },
      { provider: "codex" },
      createOperationQueue(),
    );

    expect(result.results).toEqual([{
      status: "skipped",
      provider: "codex",
      reason: "设置或源文件已变更，已取消本次同步",
    }]);
    expect(canWrite).toHaveBeenCalledExactlyOnceWith("codex");
    expect(deps.patchConfig).not.toHaveBeenCalled();
  });

  it("does not patch in dry-run mode", async () => {
    const deps = dependencies();
    deps.preferences.dryRun = true;
    const result = await runSync(deps, { provider: "codex" }, createOperationQueue());

    expect(syncRpc.output.parse(result)).toMatchObject({
      dryRun: true,
      results: [{ status: "ok", provider: "codex", written: false, added: ["example"] }],
    });
    expect(deps.patchConfig).not.toHaveBeenCalled();
  });

  it("writes models and an empty additionalModels array in one replacement patch", async () => {
    const deps = dependencies();
    deps.readConfig.mockResolvedValue({
      providers: {
        codex: {
          models: [
            { id: "manual", label: "Manual", isDefault: true },
            { id: "example", label: "Edited in Paseo" },
          ],
        },
      },
    });
    deps.readSource.mockResolvedValue({
      ok: true,
      models: [
        { id: "example", label: "Example", isDefault: true },
        { id: "new", label: "New" },
      ],
      sources: ["/fixture/.codex/models_cache.json"],
    });
    const expected = {
      providers: {
        codex: {
          models: [
            { id: "example", label: "Example", isDefault: true },
            { id: "new", label: "New" },
          ],
          additionalModels: [],
        },
      },
    };

    const result = await runSync(deps, { provider: "codex" }, createOperationQueue());

    expect(syncRpc.output.parse(result)).toMatchObject({
      dryRun: false,
      results: [{
        status: "ok",
        provider: "codex",
        target: "models",
        written: true,
        added: ["new"],
        removed: ["manual"],
        changed: [{ id: "example", fields: ["label", "isDefault"] }],
        kept: [],
      }],
    });
    expect(deps.patchConfig).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it("writes an order-only change", async () => {
    const deps = dependencies();
    deps.readSource.mockResolvedValue({
      ok: true,
      models: [{ id: "b", label: "B" }, { id: "a", label: "A" }],
      sources: [],
    });
    deps.readConfig.mockResolvedValue({
      providers: { codex: { models: [{ id: "a", label: "A" }, { id: "b", label: "B" }] } },
    });
    const expected = {
      providers: {
        codex: {
          models: [{ id: "b", label: "B" }, { id: "a", label: "A" }],
          additionalModels: [],
        },
      },
    };

    expect((await runSync(deps, { provider: "codex" }, createOperationQueue())).results[0])
      .toMatchObject({
        status: "ok",
        written: true,
        added: [],
        removed: [],
        changed: [],
        unchanged: ["b", "a"],
        reordered: true,
      });
    expect(deps.patchConfig).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it("writes an overlay-only cleanup without changing model data or order", async () => {
    const deps = dependencies();
    deps.readConfig.mockResolvedValue({
      providers: {
        codex: {
          models: [{ id: "example", label: "Example" }],
          additionalModels: [{ id: "example", label: "Example" }],
        },
      },
    });
    const expected = {
      providers: {
        codex: {
          models: [{ id: "example", label: "Example" }],
          additionalModels: [],
        },
      },
    };

    const result = await runSync(deps, { provider: "codex" }, createOperationQueue());
    expect(result.results[0]).toMatchObject({
      status: "ok",
      written: true,
      added: [],
      removed: [],
      changed: [],
      unchanged: ["example"],
      clearsAdditionalModels: true,
    });
    expect(result.results[0]).not.toHaveProperty("reordered");
    expect(deps.patchConfig).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it("does not patch a no-op", async () => {
    const deps = dependencies();
    deps.readConfig.mockResolvedValue({
      providers: { codex: { models: [{ id: "example", label: "Example" }] } },
    });

    const result = (await runSync(
      deps,
      { provider: "codex" },
      createOperationQueue(),
    )).results[0]!;
    expect(result).toMatchObject({ status: "ok", written: false, unchanged: ["example"] });
    expect(result).not.toHaveProperty("reordered");
    expect(result).not.toHaveProperty("clearsAdditionalModels");
    expect(deps.patchConfig).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { providers: { codex: { models: [] } } },
    { providers: { codex: { models: [{ id: "example", label: "Wrong label" }] } } },
    { providers: { codex: { models: [
      { id: "example", label: "Example" },
      { id: "extra", label: "Extra" },
    ] } } },
    { providers: { codex: { models: [
      { id: "example", label: "Example" },
      { id: "example", label: "Example" },
    ] } } },
    { providers: { codex: { models: [{ id: "example", label: 12345 }] } } },
    { providers: { codex: {
      models: [{ id: "example", label: "Example" }],
      additionalModels: [{ id: "legacy", label: "Legacy" }],
    } } },
  ])("rejects a mismatched read-back: %j", async (readBack) => {
    const deps = dependencies();
    deps.patchConfig.mockResolvedValue(readBack);

    expect(await runSync(deps, { provider: "codex" }, createOperationQueue())).toEqual({
      dryRun: false,
      results: [{
        status: "error",
        provider: "codex",
        error: "配置已写入，但读回校验不一致",
      }],
    });
    expect(deps.patchConfig).toHaveBeenCalledOnce();
  });

  it("rejects reordered read-back models", async () => {
    const deps = dependencies();
    deps.readSource.mockResolvedValue({
      ok: true,
      models: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
      sources: [],
    });
    deps.readConfig.mockResolvedValue({
      providers: { codex: { models: [{ id: "b", label: "B" }, { id: "a", label: "A" }] } },
    });
    deps.patchConfig.mockResolvedValue({
      providers: { codex: {
        models: [{ id: "b", label: "B" }, { id: "a", label: "A" }],
        additionalModels: [],
      } },
    });

    expect((await runSync(deps, { provider: "codex" }, createOperationQueue())).results[0])
      .toMatchObject({
        status: "error",
        error: "配置已写入，但读回校验不一致",
      });
  });

  it("accepts missing and false default flags on read-back", async () => {
    const deps = dependencies();
    deps.readSource.mockResolvedValue({
      ok: true,
      models: [{
        id: "example",
        label: "Example",
        thinkingOptions: [{ id: "low", label: "Low" }],
      }],
      sources: [],
    });
    deps.patchConfig.mockResolvedValue({
      providers: { codex: {
        models: [{
          id: "example",
          label: "Example",
          isDefault: false,
          thinkingOptions: [{ id: "low", label: "Low", isDefault: false }],
        }],
        additionalModels: [],
      } },
    });

    expect((await runSync(deps, { provider: "codex" }, createOperationQueue())).results[0])
      .toMatchObject({ status: "ok", written: true });
  });

  it("reports patch failures without leaking exception values", async () => {
    const deps = dependencies();
    deps.patchConfig.mockRejectedValue(
      new Error("credential=fixture-secret; label=private-label"),
    );

    expect(await runSync(deps, { provider: "codex" }, createOperationQueue())).toEqual({
      dryRun: false,
      results: [{
        status: "error",
        provider: "codex",
        error: "无法写入 Paseo 模型配置",
      }],
    });
  });

  it("serializes concurrent sync calls through patch completion", async () => {
    const queue = createOperationQueue();
    const first = dependencies();
    const second = dependencies();
    let releasePatch!: () => void;
    let markStarted!: () => void;
    const blocked = new Promise<void>((resolve) => { releasePatch = resolve; });
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    first.patchConfig.mockImplementation(async (patch) => {
      markStarted();
      await blocked;
      return patch;
    });

    const one = runSync(first, { provider: "codex" }, queue);
    await started;
    const two = runSync(second, { provider: "codex" }, queue);
    await Promise.resolve();
    expect(second.readConfig).not.toHaveBeenCalled();
    expect(second.patchConfig).not.toHaveBeenCalled();

    releasePatch();
    await Promise.all([one, two]);
    expect(first.patchConfig).toHaveBeenCalledOnce();
    expect(second.patchConfig).toHaveBeenCalledOnce();
  });

  it("keeps a preview queued until an in-flight patch completes", async () => {
    const queue = createOperationQueue();
    const deps = dependencies();
    let releasePatch!: () => void;
    let markStarted!: () => void;
    let previewRan = false;
    const blocked = new Promise<void>((resolve) => { releasePatch = resolve; });
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    deps.patchConfig.mockImplementation(async (patch) => {
      markStarted();
      await blocked;
      return patch;
    });

    const sync = runSync(deps, { provider: "codex" }, queue);
    await started;
    const preview = queue.run(async () => { previewRan = true; });
    await Promise.resolve();
    expect(previewRan).toBe(false);

    releasePatch();
    await Promise.all([sync, preview]);
    expect(previewRan).toBe(true);
  });

  it("continues the queue after a failed patch", async () => {
    const queue = createOperationQueue();
    const first = dependencies();
    const second = dependencies();
    first.patchConfig.mockRejectedValue(new Error("failed"));

    const [firstResult, secondResult] = await Promise.all([
      runSync(first, { provider: "codex" }, queue),
      runSync(second, { provider: "codex" }, queue),
    ]);
    expect(firstResult.results[0]).toMatchObject({ status: "error" });
    expect(secondResult.results[0]).toMatchObject({ status: "ok", written: true });
  });

  it.each(["claude", "codex", "antigravity"] as const)(
    "skips disabled %s before any IO",
    async (provider) => {
      const deps = dependencies();
      deps.preferences[provider] = false;
      expect((await runSync(
        deps,
        { provider },
        createOperationQueue(),
      )).results).toEqual([{
        status: "skipped",
        provider,
        reason: "已在设置中停用",
      }]);
      expect(deps.readSource).not.toHaveBeenCalled();
      expect(deps.readConfig).not.toHaveBeenCalled();
      expect(deps.patchConfig).not.toHaveBeenCalled();
    },
  );

  it("syncs every provider in settings order with full replacement patches", async () => {
    const deps = dependencies();
    const result = await runSync(deps, {}, createOperationQueue());

    expect(result.results.map(({ provider, status }) => ({ provider, status }))).toEqual([
      { provider: "claude", status: "ok" },
      { provider: "codex", status: "ok" },
      { provider: "antigravity", status: "ok" },
    ]);
    expect(deps.readSource.mock.calls).toEqual([
      ["claude"],
      ["codex"],
      ["antigravity"],
    ]);
    expect(deps.patchConfig.mock.calls).toEqual([
      [{ providers: {
        claude: {
          models: [{ id: "example", label: "Example" }],
          additionalModels: [],
        },
      } }],
      [{ providers: {
        codex: {
          models: [{ id: "example", label: "Example" }],
          additionalModels: [],
        },
      } }],
      [{ providers: {
        antigravity: {
          models: [{ id: "example", label: "Example" }],
          additionalModels: [],
        },
      } }],
    ]);
    expect(syncRpc.output.safeParse(result).success).toBe(true);
  });

  it("stops after a source read failure", async () => {
    const deps = dependencies();
    deps.readSource.mockResolvedValue({
      ok: false,
      error: "models_cache.json：JSON 格式无效",
    });
    expect((await runSync(deps, { provider: "codex" }, createOperationQueue())).results[0])
      .toEqual({
        provider: "codex",
        status: "error",
        error: "models_cache.json：JSON 格式无效",
      });
    expect(deps.readConfig).not.toHaveBeenCalled();
    expect(deps.patchConfig).not.toHaveBeenCalled();
  });

  it("redacts a current-config read failure", async () => {
    const deps = dependencies();
    deps.readConfig.mockRejectedValue(new Error("credential=fixture-secret"));
    expect((await runSync(deps, { provider: "codex" }, createOperationQueue())).results[0])
      .toEqual({
        status: "error",
        provider: "codex",
        error: "无法读取 Paseo 当前模型配置（codex / models）",
      });
    expect(deps.patchConfig).not.toHaveBeenCalled();
  });
});
