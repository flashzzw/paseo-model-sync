import { describe, expect, it, vi } from "vitest";
import { buildPreview, type PreviewDependencies } from "../server/preview";
import { previewRpc } from "../shared/rpc";
import { modelSyncSettings } from "../shared/settings";

function dependencies() {
  return {
    preferences: modelSyncSettings.schema.parse({}),
    readSource: vi.fn<PreviewDependencies["readSource"]>().mockResolvedValue({
      ok: true,
      models: [{ id: "example", label: "Example" }],
      sources: ["/fixture/.codex/models_cache.json"],
    }),
    readCurrent: vi.fn<PreviewDependencies["readCurrent"]>().mockResolvedValue(undefined),
    readOwned: vi.fn<PreviewDependencies["readOwned"]>().mockResolvedValue(undefined),
  };
}

describe("buildPreview", () => {
  it("returns a valid read-only diff and passes the provider and target to readers", async () => {
    const deps = dependencies();
    deps.readCurrent.mockResolvedValue([{ id: "custom", label: "Custom" }]);
    const result = await buildPreview(deps, { provider: "codex" });
    expect(previewRpc.output.parse(result)).toEqual({
      dryRun: true,
      results: [{
        status: "ok",
        provider: "codex",
        target: "models",
        sources: ["/fixture/.codex/models_cache.json"],
        summary: "新增 1，修改 0，删除 0，保留 1，未变 0",
        added: ["example"],
        removed: [],
        changed: [],
        unchanged: [],
        kept: ["custom"],
      }],
    });
    expect(result.results[0]).not.toHaveProperty("next");
    expect(deps.readSource).toHaveBeenCalledExactlyOnceWith("codex");
    expect(deps.readCurrent).toHaveBeenCalledExactlyOnceWith("codex", "models");
    expect(deps.readOwned).toHaveBeenCalledExactlyOnceWith("codex", "models");
  });

  it("honors the configured target but stays dry-run even if the preference is false", async () => {
    const deps = dependencies();
    deps.preferences = modelSyncSettings.schema.parse({ dryRun: false, codexTarget: "additionalModels" });
    const result = await buildPreview(deps, { provider: "codex" });
    expect(result.dryRun).toBe(true);
    expect(result.results[0]).toMatchObject({ status: "ok", target: "additionalModels" });
    expect(deps.readCurrent).toHaveBeenCalledExactlyOnceWith("codex", "additionalModels");
  });

  it.each(["claude", "codex"] as const)("skips a disabled %s without reading anything", async (provider) => {
    const deps = dependencies();
    deps.preferences[provider] = false;
    expect(await buildPreview(deps, { provider })).toEqual({
      dryRun: true,
      results: [{ status: "skipped", provider, reason: "已在设置中关闭" }],
    });
    expect(deps.readSource).not.toHaveBeenCalled();
    expect(deps.readCurrent).not.toHaveBeenCalled();
    expect(deps.readOwned).not.toHaveBeenCalled();
  });

  it("previews Claude through the normal readers with the additionalModels target", async () => {
    const deps = dependencies();
    const result = await buildPreview(deps, { provider: "claude" });
    expect(previewRpc.output.parse(result)).toMatchObject({
      dryRun: true,
      results: [{ status: "ok", provider: "claude", target: "additionalModels", added: ["example"] }],
    });
    expect(deps.readSource).toHaveBeenCalledExactlyOnceWith("claude");
    expect(deps.readCurrent).toHaveBeenCalledExactlyOnceWith("claude", "additionalModels");
    expect(deps.readOwned).toHaveBeenCalledExactlyOnceWith("claude", "additionalModels");
  });

  it("previews every provider in settings order when none is selected", async () => {
    const deps = dependencies();
    const result = await buildPreview(deps, {});
    expect(result.results.map(({ status, provider }) => ({ status, provider }))).toEqual([
      { status: "ok", provider: "claude" },
      { status: "ok", provider: "codex" },
    ]);
    expect(deps.readSource.mock.calls).toEqual([["claude"], ["codex"]]);
    expect(previewRpc.output.safeParse(result).success).toBe(true);
  });

  it("reports a source read failure without reading current config or ownership", async () => {
    const deps = dependencies();
    deps.readSource.mockResolvedValue({ ok: false, error: "models_cache.json: missing" });
    const result = await buildPreview(deps, { provider: "codex" });
    expect(previewRpc.output.parse(result)).toEqual({
      dryRun: true,
      results: [{ status: "error", provider: "codex", error: "models_cache.json: missing" }],
    });
    expect(deps.readCurrent).not.toHaveBeenCalled();
    expect(deps.readOwned).not.toHaveBeenCalled();
  });

  it.each([
    ["readSource", "无法读取模型源"],
    ["readCurrent", '无法读取当前模型配置 (provider "codex" target "models")'],
    ["readOwned", "无法读取模型所有权清单"],
  ] as const)("reports a rejected %s as a provider error without leaking exception values", async (reader, error) => {
    const deps = dependencies();
    deps[reader].mockRejectedValue(new Error("Reader unavailable"));
    expect(await buildPreview(deps, { provider: "codex" })).toEqual({
      dryRun: true,
      results: [{ status: "error", provider: "codex", error }],
    });
  });

  it("passes ownership through to the diff without removing unowned models", async () => {
    const deps = dependencies();
    deps.readCurrent.mockResolvedValue([
      { id: "old", label: "Old" },
      { id: "custom", label: "Custom" },
      { id: "example", label: "Previous label" },
    ]);
    deps.readOwned.mockResolvedValue(["old", "example"]);
    const result = await buildPreview(deps, { provider: "codex" });
    expect(result.results[0]).toMatchObject({
      status: "ok",
      added: [],
      removed: ["old"],
      kept: ["custom"],
      changed: [{ id: "example", fields: ["label"] }],
    });
  });

  it("validates provider selection and the mandatory dry-run result", () => {
    expect(previewRpc.input.parse({})).toEqual({});
    expect(previewRpc.input.safeParse({ provider: "other" }).success).toBe(false);
    expect(previewRpc.output.safeParse({ dryRun: false, results: [] }).success).toBe(false);
  });

  it("reports duplicate source ids as an error even when only the later entry is default", async () => {
    const deps = dependencies();
    deps.readCurrent.mockResolvedValue([{ id: "manual", label: "Manual", isDefault: true }]);
    deps.readSource.mockResolvedValue({
      ok: true,
      models: [
        { id: "example", label: "First" },
        { id: "example", label: "Second", isDefault: true },
      ],
      sources: ["/fixture/.codex/models_cache.json"],
    });

    const result = await buildPreview(deps, { provider: "codex" });
    expect(previewRpc.output.parse(result)).toEqual({
      dryRun: true,
      results: [{ status: "error", provider: "codex", error: "源模型包含重复 id" }],
    });
  });

  it("reports duplicate current ids as an error", async () => {
    const deps = dependencies();
    deps.readCurrent.mockResolvedValue([
      { id: "manual", label: "First" },
      { id: "manual", label: "Second" },
    ]);

    const result = await buildPreview(deps, { provider: "codex" });
    expect(previewRpc.output.parse(result)).toEqual({
      dryRun: true,
      results: [{ status: "error", provider: "codex", error: "Paseo 当前配置包含重复 id" }],
    });
  });
});
