import { describe, expect, it, vi } from "vitest";
import { buildPreview, type PreviewDependencies } from "../server/engine";
import { previewRpc } from "../shared/rpc";
import { modelSyncSettings } from "../shared/settings";

function dependencies(config: unknown = {}) {
  return {
    preferences: modelSyncSettings.schema.parse({}),
    readSource: vi.fn<PreviewDependencies["readSource"]>().mockResolvedValue({
      ok: true,
      models: [{ id: "example", label: "Example" }],
      sources: ["/fixture/.codex/models_cache.json"],
    }),
    readConfig: vi.fn<PreviewDependencies["readConfig"]>().mockResolvedValue(
      config as Awaited<ReturnType<PreviewDependencies["readConfig"]>>,
    ),
  };
}

describe("buildPreview", () => {
  it("exposes the schema constraints for provider selection and mandatory dry-run output", () => {
    expect(previewRpc.input.parse({})).toEqual({});
    expect(previewRpc.input.parse({ provider: "claude-work" })).toEqual({ provider: "claude-work" });
    expect(previewRpc.input.safeParse({ provider: "claude.work" }).success).toBe(false);
    expect(previewRpc.output.safeParse({ dryRun: false, results: [] }).success).toBe(false);
  });

  it("previews the complete catalog Paseo will hold, with each model's change kind", async () => {
    const deps = dependencies({
      providers: {
        codex: {
          models: [
            { id: "custom", label: "Custom" },
            { id: "example", label: "Edited in Paseo" },
          ],
        },
      },
    });

    const result = await buildPreview(deps, { provider: "codex" });
    expect(previewRpc.output.parse(result)).toEqual({
      dryRun: true,
      results: [{
        status: "ok",
        provider: "codex",
        target: "models",
        sources: ["/fixture/.codex/models_cache.json"],
        summary: "新增 0，更新 1，移除 1，保留 0，未变 0",
        models: [
          { change: "changed", model: { id: "example", label: "Example" }, fields: ["label"] },
          { change: "removed", model: { id: "custom", label: "Custom" } },
        ],
        added: [],
        removed: ["custom"],
        changed: [{ id: "example", fields: ["label"] }],
        unchanged: [],
        kept: [],
      }],
    });
    expect(previewRpc.output.parse(result)).toEqual(result);
    expect(deps.readSource).toHaveBeenCalledExactlyOnceWith("codex");
    expect(deps.readConfig).toHaveBeenCalledExactlyOnceWith();
  });

  it("reports order-only changes", async () => {
    const deps = dependencies({
      providers: { codex: { models: [{ id: "a", label: "A" }, { id: "b", label: "B" }] } },
    });
    deps.readSource.mockResolvedValue({
      ok: true,
      models: [{ id: "b", label: "B" }, { id: "a", label: "A" }],
      sources: [],
    });

    expect((await buildPreview(deps, { provider: "codex" })).results[0]).toMatchObject({
      status: "ok",
      added: [],
      removed: [],
      changed: [],
      unchanged: ["b", "a"],
      reordered: true,
    });
  });

  it("reports legacy additionalModels cleanup even when models already match", async () => {
    const deps = dependencies({
      providers: {
        codex: {
          models: [{ id: "example", label: "Example" }],
          additionalModels: [{ id: "example", label: "Example" }],
        },
      },
    });

    expect((await buildPreview(deps, { provider: "codex" })).results[0]).toMatchObject({
      status: "ok",
      added: [],
      removed: [],
      changed: [],
      unchanged: ["example"],
      clearsAdditionalModels: true,
    });
  });

  it("reports a no-op without optional change flags", async () => {
    const deps = dependencies({
      providers: { codex: { models: [{ id: "example", label: "Example" }] } },
    });

    const result = (await buildPreview(deps, { provider: "codex" })).results[0]!;
    expect(result).toMatchObject({
      status: "ok",
      added: [],
      removed: [],
      changed: [],
      unchanged: ["example"],
    });
    expect(result).not.toHaveProperty("reordered");
    expect(result).not.toHaveProperty("clearsAdditionalModels");
  });

  it("previews every provider in settings order when none is selected", async () => {
    const deps = dependencies();
    const result = await buildPreview(deps, {});

    expect(result.results.map(({ status, provider }) => ({ status, provider }))).toEqual([
      { status: "ok", provider: "claude" },
      { status: "ok", provider: "codex" },
      { status: "ok", provider: "antigravity" },
    ]);
    expect(deps.readSource.mock.calls).toEqual([
      ["claude"],
      ["codex"],
      ["antigravity"],
    ]);
    expect(previewRpc.output.safeParse(result).success).toBe(true);
  });

  it.each(["claude", "codex", "antigravity"] as const)(
    "skips a disabled %s before reading source or config",
    async (provider) => {
      const deps = dependencies();
      deps.preferences[provider] = false;
      expect(await buildPreview(deps, { provider })).toEqual({
        dryRun: true,
        results: [{ status: "skipped", provider, reason: "已在设置中停用" }],
      });
      expect(deps.readSource).not.toHaveBeenCalled();
      expect(deps.readConfig).not.toHaveBeenCalled();
    },
  );

  it("reports source failures before reading current config", async () => {
    const deps = dependencies();
    deps.readSource.mockResolvedValue({ ok: false, error: "models_cache.json: missing" });

    expect(await buildPreview(deps, { provider: "codex" })).toEqual({
      dryRun: true,
      results: [{
        status: "error",
        provider: "codex",
        error: "models_cache.json: missing",
      }],
    });
    expect(deps.readConfig).not.toHaveBeenCalled();
  });

  it.each([
    {
      config: { providers: { codex: { models: [{ id: "missing-label" }] } } },
      error: /codex \/ models/,
    },
    {
      config: { providers: { codex: { additionalModels: [{ id: "missing-label" }] } } },
      error: /codex \/ additionalModels/,
    },
  ])("reports invalid current config without leaking details: %j", async ({ config, error }) => {
    const deps = dependencies(config);
    const result = (await buildPreview(deps, { provider: "codex" })).results[0]!;
    expect(result).toMatchObject({ status: "error", provider: "codex" });
    expect(result).toEqual(expect.objectContaining({ error: expect.stringMatching(error) }));
  });

  it.each([
    ["readSource", "无法读取本地模型源"],
    ["readConfig", "无法读取 Paseo 当前模型配置（codex / models）"],
  ] as const)("redacts a rejected %s", async (reader, error) => {
    const deps = dependencies();
    deps[reader].mockRejectedValue(new Error("Reader unavailable"));
    expect(await buildPreview(deps, { provider: "codex" })).toEqual({
      dryRun: true,
      results: [{ status: "error", provider: "codex", error }],
    });
  });

  it("reports duplicate source IDs", async () => {
    const deps = dependencies({ providers: { codex: { models: [] } } });
    deps.readSource.mockResolvedValue({
      ok: true,
      models: [
        { id: "example", label: "First" },
        { id: "example", label: "Second", isDefault: true },
      ],
      sources: [],
    });

    expect((await buildPreview(deps, { provider: "codex" })).results[0]).toMatchObject({
      status: "error",
      error: "源模型列表包含重复 ID",
    });
  });
});
