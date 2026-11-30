import { describe, expect, it, vi } from "vitest";
import { readCurrentModels, type CurrentModelsConfig } from "../server/current";
import { runSync, serialized, type SyncDependencies } from "../server/engine";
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
    ownership: {
      read: vi.fn<SyncDependencies["ownership"]["read"]>().mockResolvedValue(undefined),
      write: vi.fn<SyncDependencies["ownership"]["write"]>().mockResolvedValue(undefined),
    },
  };
}

/** The ownership list a failed sync leaves behind: only the pre-patch intent claim, if any. */
function lastOwned(deps: ReturnType<typeof dependencies>): string[] | undefined {
  return deps.ownership.write.mock.calls.at(-1)?.[2];
}

describe("runSync", () => {
  it("reads dependencies after earlier queued work, using the latest dry-run setting", async () => {
    const deps = dependencies();
    let release!: () => void;
    const hold = serialized(() => new Promise<void>(resolve => { release = resolve; }));
    await Promise.resolve();
    const resolveDeps = vi.fn(async () => deps);
    const sync = runSync(resolveDeps, { provider: "codex" });
    expect(resolveDeps).not.toHaveBeenCalled();
    deps.preferences.dryRun = true;
    release(); await hold;
    expect((await sync).dryRun).toBe(true);
    expect(deps.patchConfig).not.toHaveBeenCalled();
    expect(deps.ownership.write).not.toHaveBeenCalled();
  });

  it("cancels before ownership or config changes when the execution guard closes", async () => {
    const deps = dependencies();
    const canWrite = vi.fn(async () => false);
    expect((await runSync({...deps,canWrite},{provider:"codex"})).results[0]?.status).toBe("skipped");
    expect(canWrite).toHaveBeenCalledWith("codex");
    expect(deps.patchConfig).not.toHaveBeenCalled();
    expect(deps.ownership.write).not.toHaveBeenCalled();
  });

  it("cancels a patch if settings change while the ownership intent is being written", async () => {
    const deps = dependencies();
    const canWrite = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    expect((await runSync({...deps,canWrite},{provider:"codex"})).results[0]?.status).toBe("skipped");
    expect(deps.patchConfig).not.toHaveBeenCalled();
    expect(lastOwned(deps)).toEqual(["example"]);
  });

  it("reports a dry run without patching config or writing ownership", async () => {
    const deps = dependencies();
    deps.preferences.dryRun = true;
    const result = await runSync(deps, { provider: "codex" });
    expect(syncRpc.output.parse(result)).toMatchObject({
      dryRun: true,
      results: [{ status: "ok", written: false, added: ["example"] }],
    });
    expect(deps.patchConfig).not.toHaveBeenCalled();
    expect(deps.ownership.write).not.toHaveBeenCalled();
  });

  it.each(["models", "additionalModels"] as const)("writes the full next array to %s and then records only source IDs", async (target) => {
    const deps = dependencies();
    deps.preferences.codexTarget = target;
    deps.readConfig.mockResolvedValue({ providers: { codex: { [target]: [
      { id: "manual", label: "Manual", isDefault: true },
      { id: "example", label: "Edited in Paseo" },
      { id: "old", label: "Old source model" },
    ] } } });
    deps.ownership.read.mockResolvedValue(["example", "old"]);
    deps.readSource.mockResolvedValue({
      ok: true,
      models: [{ id: "example", label: "Example", isDefault: true }, { id: "new", label: "New" }],
      sources: ["/fixture/.codex/models_cache.json"],
    });
    deps.patchConfig.mockImplementation(async (patch) => {
      // Before patching, ownership already claims every source id (and keeps the old ones).
      expect(deps.ownership.write).toHaveBeenCalledExactlyOnceWith("codex", target, ["example", "old", "new"]);
      return patch;
    });

    const result = await runSync(deps, { provider: "codex" });
    expect(syncRpc.output.parse(result)).toMatchObject({ dryRun: false, results: [{
      status: "ok", written: true, target, added: ["new"], removed: ["old"], kept: ["manual"],
    }] });
    expect(deps.patchConfig).toHaveBeenCalledExactlyOnceWith({ providers: { codex: { [target]: [
      { id: "manual", label: "Manual" },
      { id: "example", label: "Example", isDefault: true },
      { id: "new", label: "New" },
    ] } } });
    expect(deps.ownership.read).toHaveBeenCalledExactlyOnceWith("codex", target);
    expect(deps.ownership.write).toHaveBeenCalledTimes(2);
    expect(lastOwned(deps)).toEqual(["example", "new"]);
  });

  it("does not patch or rewrite ownership when everything is unchanged", async () => {
    const deps = dependencies();
    deps.readConfig.mockResolvedValue({ providers: { codex: { models: [{ id: "example", label: "Example" }] } } });
    deps.ownership.read.mockResolvedValue(["example"]);
    const result = await runSync(deps, { provider: "codex" });
    expect(result.results[0]).toMatchObject({ status: "ok", written: false, unchanged: ["example"] });
    expect(deps.patchConfig).not.toHaveBeenCalled();
    expect(deps.ownership.write).not.toHaveBeenCalled();
  });

  it.each([undefined, ["example", "already-missing"]])("repairs ownership without a patch when models match: %j", async (owned) => {
    const deps = dependencies();
    deps.readConfig.mockResolvedValue({ providers: { codex: { models: [{ id: "example", label: "Example" }] } } });
    deps.ownership.read.mockResolvedValue(owned);
    expect((await runSync(deps, { provider: "codex" })).results[0]).toMatchObject({ status: "ok", written: false });
    expect(deps.patchConfig).not.toHaveBeenCalled();
    expect(deps.ownership.write).toHaveBeenCalledExactlyOnceWith("codex", "models", ["example"]);
  });

  it.each([undefined, ["example", "already-missing"]])("dry run never writes ownership, even when models match: %j", async (owned) => {
    const deps = dependencies();
    deps.preferences.dryRun = true;
    deps.readConfig.mockResolvedValue({ providers: { codex: { models: [{ id: "example", label: "Example" }] } } });
    deps.ownership.read.mockResolvedValue(owned);
    expect((await runSync(deps, { provider: "codex" })).results[0]).toMatchObject({ status: "ok", written: false });
    expect(deps.patchConfig).not.toHaveBeenCalled();
    expect(deps.ownership.write).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { providers: { codex: { models: [] } } },
    { providers: { codex: { models: [{ id: "example", label: "Wrong label" }] } } },
    { providers: { codex: { models: [{ id: "example", label: "Example" }, { id: "extra", label: "Extra" }] } } },
    { providers: { codex: { models: [{ id: "example", label: "Example" }, { id: "example", label: "Example" }] } } },
    { providers: { codex: { models: [{ id: "example", label: 12345 }] } } },
  ])("rejects a mismatched read-back without updating ownership: %j", async (config) => {
    const deps = dependencies();
    deps.patchConfig.mockResolvedValue(config);
    expect(await runSync(deps, { provider: "codex" })).toEqual({
      dryRun: false,
      results: [{ status: "error", provider: "codex", error: "配置已写入，但读回校验不一致" }],
    });
    expect(deps.patchConfig).toHaveBeenCalledOnce();
    // Only the pre-patch intent claim was written; the final record was not.
    expect(deps.ownership.write).toHaveBeenCalledOnce();
    expect(lastOwned(deps)).toEqual(["example"]);
  });

  it("rejects reordered read-back models", async () => {
    const deps = dependencies();
    deps.readConfig.mockResolvedValue({ providers: { codex: { models: [{ id: "manual", label: "Manual" }] } } });
    deps.patchConfig.mockResolvedValue({ providers: { codex: { models: [
      { id: "example", label: "Example" }, { id: "manual", label: "Manual" },
    ] } } });
    expect((await runSync(deps, { provider: "codex" })).results[0]).toMatchObject({ status: "error", error: "配置已写入，但读回校验不一致" });
    // The intent claim never includes the manual entry.
    expect(deps.ownership.write).toHaveBeenCalledOnce();
    expect(lastOwned(deps)).toEqual(["example"]);
  });

  it("accepts missing and false default flags as equivalent on read-back", async () => {
    const deps = dependencies();
    deps.readSource.mockResolvedValue({
      ok: true,
      models: [{ id: "example", label: "Example", thinkingOptions: [{ id: "low", label: "Low" }] }],
      sources: [],
    });
    deps.patchConfig.mockResolvedValue({ providers: { codex: { models: [{
      id: "example", label: "Example", isDefault: false,
      thinkingOptions: [{ id: "low", label: "Low", isDefault: false }],
    }] } } });
    expect((await runSync(deps, { provider: "codex" })).results[0]).toMatchObject({ status: "ok", written: true });
    expect(lastOwned(deps)).toEqual(["example"]);
  });

  it("reports patch failures without leaking config values or writing ownership", async () => {
    const deps = dependencies();
    deps.patchConfig.mockRejectedValue(new Error("credential=fixture-secret; label=private-label"));
    expect(await runSync(deps, { provider: "codex" })).toEqual({
      dryRun: false,
      results: [{ status: "error", provider: "codex", error: "无法写入 Paseo 模型配置" }],
    });
    expect(deps.ownership.write).toHaveBeenCalledOnce();
    expect(lastOwned(deps)).toEqual(["example"]);
  });

  it("deletes previously owned IDs on the second sync while retaining manual entries", async () => {
    const deps = dependencies();
    let config: CurrentModelsConfig = { providers: { codex: { models: [{ id: "manual", label: "Manual" }] } } };
    let owned: string[] | undefined;
    deps.readConfig.mockImplementation(async () => config);
    deps.patchConfig.mockImplementation(async (patch) => (config = patch));
    deps.ownership.read.mockImplementation(async () => owned);
    deps.ownership.write.mockImplementation(async (_provider, _target, ids) => { owned = ids; });

    expect((await runSync(deps, { provider: "codex" })).results[0]).toMatchObject({ status: "ok", written: true });
    expect(owned).toEqual(["example"]);
    deps.readSource.mockResolvedValue({ ok: true, models: [], sources: [] });
    expect((await runSync(deps, { provider: "codex" })).results[0]).toMatchObject({
      status: "ok", written: true, removed: ["example"], kept: ["manual"],
    });
    expect(readCurrentModels(config, "codex", "models")).toEqual([{ id: "manual", label: "Manual" }]);
    expect(owned).toEqual([]);
  });

  it("serializes concurrent calls through completion of the ownership write", async () => {
    const first = dependencies();
    const second = dependencies();
    const calls: string[] = [];
    let releasePatch!: () => void;
    let markStarted!: () => void;
    const blocked = new Promise<void>((resolve) => { releasePatch = resolve; });
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    first.patchConfig.mockImplementation(async (patch) => {
      calls.push("first patch start");
      markStarted();
      await blocked;
      calls.push("first patch end");
      return patch;
    });
    first.ownership.write.mockImplementation(async () => { calls.push("first ownership"); });
    second.patchConfig.mockImplementation(async (patch) => { calls.push("second patch"); return patch; });
    second.ownership.write.mockImplementation(async () => { calls.push("second ownership"); });

    const one = runSync(first, { provider: "codex" });
    await started;
    const two = runSync(second, { provider: "codex" });
    try {
      await Promise.resolve();
      expect(second.readConfig).not.toHaveBeenCalled();
      expect(second.patchConfig).not.toHaveBeenCalled();
    } finally {
      releasePatch();
      await Promise.all([one, two]);
    }
    expect(calls).toEqual([
      "first ownership", "first patch start", "first patch end", "first ownership",
      "second ownership", "second patch", "second ownership",
    ]);
  });

  it("holds a preview queued behind an in-flight sync until ownership is recorded", async () => {
    // Sol review P2: a preview must not read config before a sync and ownership after it.
    const deps = dependencies();
    const calls: string[] = [];
    let releasePatch!: () => void;
    let markStarted!: () => void;
    const blocked = new Promise<void>((resolve) => { releasePatch = resolve; });
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    deps.patchConfig.mockImplementation(async (patch) => {
      markStarted();
      await blocked;
      return patch;
    });
    deps.ownership.write.mockImplementation(async () => { calls.push("sync ownership"); });

    const sync = runSync(deps, { provider: "codex" });
    await started;
    const preview = serialized(async () => { calls.push("preview"); });
    await Promise.resolve();
    expect(calls).toEqual(["sync ownership"]);
    releasePatch();
    await Promise.all([sync, preview]);
    expect(calls).toEqual(["sync ownership", "sync ownership", "preview"]);
  });

  it("continues the queue after a failed patch", async () => {
    const first = dependencies();
    first.patchConfig.mockRejectedValue(new Error("failed"));
    const second = dependencies();
    const results = await Promise.all([runSync(first, {}), runSync(second, {})]);
    expect(results[0]?.results[1]).toMatchObject({ status: "error" });
    expect(results[1]?.results[1]).toMatchObject({ status: "ok", written: true });
  });

  it.each(["claude", "codex"] as const)("skips disabled %s before any IO", async (provider) => {
    const deps = dependencies();
    deps.preferences[provider] = false;
    expect((await runSync(deps, { provider })).results).toEqual([{ status: "skipped", provider, reason: "已在设置中停用" }]);
    expect(deps.readSource).not.toHaveBeenCalled();
    expect(deps.readConfig).not.toHaveBeenCalled();
    expect(deps.ownership.read).not.toHaveBeenCalled();
    expect(deps.patchConfig).not.toHaveBeenCalled();
    expect(deps.ownership.write).not.toHaveBeenCalled();
  });

  it("syncs both providers in order with their configured targets", async () => {
    const deps = dependencies();
    const result = await runSync(deps, {});
    expect(result.results.map(({ provider, status }) => ({ provider, status }))).toEqual([
      { provider: "claude", status: "ok" }, { provider: "codex", status: "ok" },
    ]);
    expect(result.results[0]).toMatchObject({ target: "additionalModels", written: true });
    expect(deps.readSource.mock.calls).toEqual([["claude"], ["codex"]]);
    expect(deps.patchConfig.mock.calls).toEqual([
      [{ providers: { claude: { additionalModels: [{ id: "example", label: "Example" }] } } }],
      [{ providers: { codex: { models: [{ id: "example", label: "Example" }] } } }],
    ]);
    expect(deps.ownership.read.mock.calls).toEqual([["claude", "additionalModels"], ["codex", "models"]]);
    expect(deps.ownership.write.mock.calls).toEqual([
      ["claude", "additionalModels", ["example"]], ["claude", "additionalModels", ["example"]],
      ["codex", "models", ["example"]], ["codex", "models", ["example"]],
    ]);
    expect(syncRpc.output.safeParse(result).success).toBe(true);
  });

  it("stops after a source read failure", async () => {
    const deps = dependencies();
    deps.readSource.mockResolvedValue({ ok: false, error: "models_cache.json：JSON 格式无效" });
    expect((await runSync(deps, { provider: "codex" })).results[0]).toEqual({
      provider: "codex", status: "error", error: "models_cache.json：JSON 格式无效",
    });
    expect(deps.readConfig).not.toHaveBeenCalled();
    expect(deps.ownership.read).not.toHaveBeenCalled();
    expect(deps.patchConfig).not.toHaveBeenCalled();
    expect(deps.ownership.write).not.toHaveBeenCalled();
  });

  it("does not patch when ownership cannot be read", async () => {
    const deps = dependencies();
    deps.ownership.read.mockRejectedValue(new Error("corrupt: fixture-secret"));
    expect((await runSync(deps, { provider: "codex" })).results[0]).toEqual({
      status: "error", provider: "codex", error: "无法读取同步记录文件",
    });
    expect(deps.patchConfig).not.toHaveBeenCalled();
    expect(deps.ownership.write).not.toHaveBeenCalled();
  });

  it("keeps written models managed when the post-patch ownership write fails", async () => {
    // Sol review P3: first sync writes `example`, the final ownership write fails, then the source
    // drops `example`. The next sync must still recognise `example` as plugin-written and remove it.
    const deps = dependencies();
    let config: CurrentModelsConfig = { providers: { codex: { models: [{ id: "manual", label: "Manual" }] } } };
    let owned: string[] | undefined;
    let failFinalWrite = true;
    deps.readConfig.mockImplementation(async () => config);
    deps.patchConfig.mockImplementation(async (patch) => (config = patch));
    deps.ownership.read.mockImplementation(async () => owned);
    deps.ownership.write.mockImplementation(async (_provider, _target, ids) => {
      if (failFinalWrite && readCurrentModels(config, "codex", "models")?.some((model) => model.id === "example")) {
        failFinalWrite = false;
        throw new Error("disk full");
      }
      owned = ids;
    });

    expect((await runSync(deps, { provider: "codex" })).results[0]).toMatchObject({ status: "error" });
    deps.readSource.mockResolvedValue({ ok: true, models: [], sources: [] });
    expect((await runSync(deps, { provider: "codex" })).results[0]).toMatchObject({
      status: "ok", written: true, removed: ["example"], kept: ["manual"],
    });
    expect(readCurrentModels(config, "codex", "models")).toEqual([{ id: "manual", label: "Manual" }]);
    expect(owned).toEqual([]);
  });

  it("distinguishes ownership write failure after config was written", async () => {
    const deps = dependencies();
    deps.ownership.write
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("disk error: fixture-secret"));
    expect((await runSync(deps, { provider: "codex" })).results[0]).toEqual({
      status: "error", provider: "codex", error: "配置已写入，但更新同步记录文件失败",
    });
    expect(deps.patchConfig).toHaveBeenCalledOnce();
  });

  it("does not patch when the pre-patch ownership claim fails", async () => {
    const deps = dependencies();
    deps.ownership.write.mockRejectedValue(new Error("disk error: fixture-secret"));
    expect((await runSync(deps, { provider: "codex" })).results[0]).toEqual({
      status: "error", provider: "codex", error: "无法更新同步记录文件",
    });
    expect(deps.patchConfig).not.toHaveBeenCalled();
  });
});
