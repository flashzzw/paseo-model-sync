import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAutoSync, type AutoSyncDependencies } from "../server/auto-sync";
import { modelSyncSettings, type SyncProvider } from "../shared/settings";
import type { ModelSourceResult } from "../shared/model";
import { runSync } from "../server/engine";
import { readCurrentModels, type CurrentModelsConfig } from "../server/current";

const cleanups: (() => Promise<void>)[] = [];
beforeEach(() => vi.useFakeTimers());
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.useRealTimers();
});

function harness() {
  let preferences = modelSyncSettings.schema.parse({ autoSync: true });
  const callbacks = new Map<SyncProvider, () => void>();
  const deps: AutoSyncDependencies = {
    readPreferences: vi.fn(async () => preferences),
    readSource: vi.fn(async (provider): Promise<ModelSourceResult> => ({
      ok: true, models: [{ id: provider, label: provider }], sources: [`/${provider}/settings.json`],
    })),
    paths: (provider) => [`/${provider}/settings.json`],
    watch: vi.fn((paths, changed) => {
      const provider = paths[0]!.includes("claude") ? "claude" : "codex";
      callbacks.set(provider, changed);
      return () => { callbacks.delete(provider); };
    }),
    stamp: vi.fn(async () => "stable"),
    execute: vi.fn<AutoSyncDependencies["execute"]>(async (provider, source, _preferences, current) => {
      if (!await current()) return { status: "skipped", provider, reason: "cancelled" };
      return { status: "ok", provider, target: "models", sources: source.sources, summary: "checked",
        added: [], removed: [], changed: [], kept: [], unchanged: source.models.map(m => m.id), written: false };
    }),
  };
  const auto = createAutoSync(deps);
  cleanups.push(() => auto.dispose());
  const configure = (patch = {}) => {
    preferences = { ...preferences, ...patch };
    auto.configure(preferences);
  };
  return { auto, deps, configure, callbacks, advance: () => vi.advanceTimersByTimeAsync(1500) };
}

describe("automatic synchronization", () => {
  it("reconciles a reverted source after an older in-flight patch finishes", async () => {
    const h = harness();
    let config: CurrentModelsConfig = {};
    let owned: string[] | undefined;
    let release!: () => void;
    vi.mocked(h.deps.readSource).mockResolvedValue({ok:true,models:[{id:"a",label:"A"}],sources:[]});
    vi.mocked(h.deps.execute).mockImplementation(async (provider, source, preferences, current) => {
      const result = await runSync({
        preferences, readSource: async () => source, readConfig: async () => config,
        patchConfig: async patch => {
          config = patch;
          if (source.models[0]?.id === "b") await new Promise<void>(resolve=>{release=resolve;});
          return patch;
        },
        canWrite: current,
        ownership: { read: async()=>owned, write: async(_provider,_target,ids)=>{owned=[...ids];} },
      },{provider});
      return result.results[0]!;
    });
    h.configure({codex:false,dryRun:false,claudeTarget:"models"}); await h.advance();
    vi.mocked(h.deps.readSource).mockResolvedValue({ok:true,models:[{id:"b",label:"B"}],sources:[]});
    h.callbacks.get("claude")!(); await h.advance();
    expect(readCurrentModels(config,"claude","models")?.map(m=>m.id)).toEqual(["b"]);
    vi.mocked(h.deps.readSource).mockResolvedValue({ok:true,models:[{id:"a",label:"A"}],sources:[]});
    h.callbacks.get("claude")!(); release(); await h.advance();
    expect(readCurrentModels(config,"claude","models")?.map(m=>m.id)).toEqual(["a"]);
    expect(owned).toEqual(["a"]);
  });

  it("restores source A after source B was patched but its final ownership write failed", async () => {
    const h = harness();
    let config: CurrentModelsConfig = {};
    let owned: string[] | undefined;
    let failFinal = false;
    vi.mocked(h.deps.readSource).mockResolvedValue({ok:true,models:[{id:"a",label:"A"}],sources:[]});
    vi.mocked(h.deps.execute).mockImplementation(async (provider, source, preferences, current) => {
      const result = await runSync({
        preferences, readSource: async () => source, readConfig: async () => config,
        patchConfig: async patch => (config = patch), canWrite: current,
        ownership: {
          read: async () => owned,
          write: async (_provider, target, ids) => {
            if (failFinal && readCurrentModels(config, provider, target)?.some(m=>m.id==="b")) {
              failFinal = false;
              throw new Error("post-patch failure");
            }
            owned = [...ids];
          },
        },
      }, { provider });
      return result.results[0]!;
    });
    h.configure({codex:false,dryRun:false,claudeTarget:"models"});
    await h.advance();
    expect(readCurrentModels(config,"claude","models")?.map(m=>m.id)).toEqual(["a"]);
    failFinal = true;
    vi.mocked(h.deps.readSource).mockResolvedValue({ok:true,models:[{id:"b",label:"B"}],sources:[]});
    h.callbacks.get("claude")!(); await h.advance();
    expect(h.auto.status("claude").phase).toBe("error");
    expect(readCurrentModels(config,"claude","models")?.map(m=>m.id)).toEqual(["b"]);
    vi.mocked(h.deps.readSource).mockResolvedValue({ok:true,models:[{id:"a",label:"A"}],sources:[]});
    h.callbacks.get("claude")!(); await h.advance();
    expect(readCurrentModels(config,"claude","models")?.map(m=>m.id)).toEqual(["a"]);
    expect(owned).toEqual(["a"]);
  });

  it("starts without a UI call, selects providers and passes through dry-run mode", async () => {
    const h = harness();
    h.configure({ codex: false });
    await h.advance();
    expect(h.deps.execute).toHaveBeenCalledTimes(1);
    expect(vi.mocked(h.deps.execute).mock.calls[0]?.[0]).toBe("claude");
    expect(vi.mocked(h.deps.execute).mock.calls[0]?.[2].dryRun).toBe(true);
    expect(h.auto.status("claude")).toMatchObject({ phase: "preview", summary: "checked" });
    expect(h.callbacks.has("codex")).toBe(false);
  });

  it("coalesces bursts and skips unrelated source metadata changes", async () => {
    const h = harness();
    h.configure({ codex: false });
    for (let i = 0; i < 20; i++) h.callbacks.get("claude")!();
    await h.advance();
    expect(h.deps.execute).toHaveBeenCalledTimes(1);
    h.callbacks.get("claude")!();
    await h.advance();
    expect(h.deps.execute).toHaveBeenCalledTimes(1);
  });

  it("resyncs after a model change, target change or transition from preview to apply", async () => {
    const h = harness();
    h.configure({ codex: false });
    await h.advance();
    vi.mocked(h.deps.readSource).mockResolvedValue({ok:true,models:[{id:"new",label:"New"}],sources:[]});
    h.callbacks.get("claude")!();
    await h.advance();
    h.configure({ dryRun: false });
    await h.advance();
    h.configure({ claudeTarget: "models" });
    await h.advance();
    expect(h.deps.execute).toHaveBeenCalledTimes(4);
    expect(h.auto.status("claude")).toMatchObject({ phase: "synced", lastSyncedAt: expect.any(String) });
  });

  it("stops pending tasks and releases watchers when a provider or all automation is disabled", async () => {
    const h = harness();
    h.configure();
    h.configure({ claude: false });
    await h.advance();
    expect(vi.mocked(h.deps.execute).mock.calls.map(c=>c[0])).toEqual(["codex"]);
    h.callbacks.get("codex")!();
    h.configure({ autoSync: false });
    await h.advance();
    expect(h.callbacks.size).toBe(0);
    expect(h.deps.execute).toHaveBeenCalledTimes(1);
  });

  it("rechecks cancellation after work has entered the execution queue", async () => {
    const h = harness();
    let allowed: (() => Promise<boolean>) | undefined;
    let finish: (() => void) | undefined;
    vi.mocked(h.deps.execute).mockImplementation(async (provider,_source,_preferences,current) => {
      allowed = current;
      await new Promise<void>(resolve => { finish=resolve; });
      return {status:"skipped",provider,reason:"cancelled"};
    });
    h.configure({ codex: false });
    await h.advance();
    expect(await allowed!()).toBe(true);
    h.configure({ autoSync: false });
    expect(await allowed!()).toBe(false);
    finish!();
    await Promise.resolve();
    expect(h.auto.status("claude").phase).toBe("idle");
  });

  it("does not apply a source that changes during the stability check", async () => {
    const h = harness();
    h.configure({ codex: false });
    vi.mocked(h.deps.stamp!).mockResolvedValueOnce("old").mockResolvedValue("new");
    await h.advance();
    expect(h.deps.execute).not.toHaveBeenCalled();
    await h.advance();
    expect(h.deps.execute).toHaveBeenCalledTimes(1);
  });

  it("does not turn an empty or unreadable source into deletion, while the other provider succeeds", async () => {
    const h = harness();
    vi.mocked(h.deps.readSource).mockImplementation(async provider => provider === "claude"
      ? {ok:true,models:[],sources:[]}
      : {ok:true,models:[{id:"codex",label:"Codex"}],sources:[]});
    h.configure({ dryRun: false });
    await h.advance();
    expect(h.auto.status("claude")).toMatchObject({phase:"paused",error:expect.stringContaining("为空")});
    expect(vi.mocked(h.deps.execute).mock.calls.map(c=>c[0])).toEqual(["codex"]);
    vi.mocked(h.deps.readSource).mockResolvedValue({ok:false,error:"无效 JSON"});
    h.callbacks.get("claude")!();
    await h.advance();
    expect(h.auto.status("claude")).toMatchObject({phase:"error",error:"无效 JSON"});
  });

  it("bounds retries and recovers when a file event supplies a valid source", async () => {
    const h = harness();
    h.configure({ codex: false });
    vi.mocked(h.deps.readSource).mockResolvedValue({ok:false,error:"missing"});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.deps.readSource).toHaveBeenCalledTimes(4);
    expect(h.deps.execute).not.toHaveBeenCalled();
    vi.mocked(h.deps.readSource).mockResolvedValue({ok:true,models:[{id:"ok",label:"OK"}],sources:[]});
    h.callbacks.get("claude")!();
    await h.advance();
    expect(h.auto.status("claude").phase).toBe("preview");
  });

  it("invalid settings stop listeners and disposal prevents subsequent work", async () => {
    const h = harness();
    h.configure();
    h.auto.configure(null);
    await h.advance();
    expect(h.callbacks.size).toBe(0);
    expect(h.deps.execute).not.toHaveBeenCalled();
    h.configure();
    await h.auto.dispose();
    await h.advance();
    expect(h.deps.execute).not.toHaveBeenCalled();
    expect(h.callbacks.size).toBe(0);
  });

  it("records structured diff counts and clears stale summary/counts when paused", async () => {
    const h = harness();
    h.configure({ codex: false });
    await h.advance();
    expect(h.auto.status("claude")).toMatchObject({
      phase: "preview",
      counts: { added: 0, changed: 0, removed: 0, kept: 0, unchanged: 1 },
    });

    vi.mocked(h.deps.readSource).mockResolvedValue({ ok: true, models: [], sources: [] });
    h.callbacks.get("claude")!();
    await h.advance();
    expect(h.auto.status("claude")).toMatchObject({
      phase: "paused",
      summary: undefined,
      counts: undefined,
      error: expect.stringContaining("为空"),
    });
  });

  it("cancels an in-flight stability wait immediately on dispose", async () => {
    const h = harness();
    h.configure({ codex: false });
    // Advance past debounce (1000ms) so check() enters the 250ms stability wait.
    await vi.advanceTimersByTimeAsync(1000);
    await expect(h.auto.dispose()).resolves.toBeUndefined();
    expect(h.deps.execute).not.toHaveBeenCalled();
  });
});
