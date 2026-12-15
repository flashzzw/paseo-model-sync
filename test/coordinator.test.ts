import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PaseoModel, ProviderSnapshotLike, SnapshotEntryLike } from "../shared/model";
import type { StatusSnapshot } from "../shared/rpc";
import { modelSyncSettings, type ModelSyncPreferences } from "../shared/settings";
import {
  createSyncCoordinator,
  type CoordinatorPaseo,
  type CoordinatorSettingsState,
  type DaemonConfigShape,
  type ModelsConfigPatch,
} from "../server/coordinator";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "model-sync-coord-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

class FakeSettingsStore {
  state: CoordinatorSettingsState;
  private listeners = new Set<(state: CoordinatorSettingsState) => void>();

  constructor(initial: Partial<ModelSyncPreferences> = {}) {
    this.state = { status: "ready", values: modelSyncSettings.schema.parse(initial) };
  }

  read = async (): Promise<CoordinatorSettingsState> => this.state;

  subscribe = (listener: (state: CoordinatorSettingsState) => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  update(next: Partial<ModelSyncPreferences>) {
    this.state = { status: "ready", values: modelSyncSettings.schema.parse(next) };
    for (const listener of this.listeners) listener(this.state);
  }
}

class FakePaseo {
  config: DaemonConfigShape;
  available: { provider: string; available: boolean }[];
  patches: ModelsConfigPatch[] = [];
  refreshCalls: (string[] | undefined)[] = [];
  snapshotEntries: Record<string, SnapshotEntryLike> = {};
  onRefresh?: (providers: string[] | undefined) => Promise<void> | void;
  listAvailableError: Error | null = null;
  refreshError: Error | null = null;

  constructor(
    config: DaemonConfigShape = { providers: {} },
    available: { provider: string; available: boolean }[] = [
      { provider: "claude", available: true },
      { provider: "codex", available: true },
      { provider: "copilot", available: true },
    ],
  ) {
    this.config = config;
    this.available = available;
  }

  private buildSnapshot(): ProviderSnapshotLike {
    return { entries: Object.values(this.snapshotEntries) };
  }

  api: CoordinatorPaseo = {
    config: {
      get: async () => ({ config: structuredClone(this.config) }),
      patch: async (patch) => {
        this.patches.push(structuredClone(patch));
        const nextProviders = { ...(this.config.providers ?? {}) };
        for (const [provider, update] of Object.entries(patch.providers)) {
          nextProviders[provider] = {
            ...(nextProviders[provider] ?? {}),
            models: structuredClone(update.models),
            additionalModels: structuredClone(update.additionalModels),
          };
        }
        this.config = { providers: nextProviders };
        return { config: structuredClone(this.config) };
      },
    },
    providers: {
      listAvailable: async () => {
        if (this.listAvailableError) throw this.listAvailableError;
        return { providers: [...this.available] };
      },
      snapshot: async () => structuredClone(this.buildSnapshot()),
      refresh: async (options) => {
        this.refreshCalls.push(options?.providers ? [...options.providers] : undefined);
        if (this.refreshError) throw this.refreshError;
        if (this.onRefresh) await this.onRefresh(options?.providers);
        return { acknowledged: true };
      },
    },
  };
}

class FakeWatchHub {
  created: { paths: string[]; closed: boolean; trigger: () => void }[] = [];

  watch = (paths: string[], onChange: () => void): (() => void) => {
    const entry = { paths: [...paths], closed: false, trigger: onChange };
    this.created.push(entry);
    return () => {
      entry.closed = true;
    };
  };

  activeCount(): number {
    return this.created.filter((w) => !w.closed).length;
  }
}

async function flush(ms = 40): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe("SyncCoordinator (pure injected ports, zero vi.mock)", () => {
  it("publishes only picker fields and stays synced when Paseo strips capability metadata", async () => {
    const dir = await makeTempDir();
    const model = { id: "custom", label: "Custom", metadata: { contextLimit: 200_000, modalitiesInput: ["text"] } };
    const settings = new FakeSettingsStore({
      autoSyncMode: "off",
      providers: { codex: { customModels: [model] } },
    });
    const paseo = new FakePaseo({ providers: { codex: { models: [] } } });
    const originalPatch = paseo.api.config.patch;
    paseo.api.config.patch = async (patch) => {
      await originalPatch(patch);
      for (const entry of Object.values(paseo.config.providers ?? {})) {
        if (Array.isArray(entry.models)) {
          entry.models = (entry.models as PaseoModel[]).map(({ metadata: _metadata, ...picker }) => picker);
        }
      }
      return { config: structuredClone(paseo.config) };
    };
    const coordinator = createSyncCoordinator({
      readSettings: settings.read,
      subscribeSettings: settings.subscribe,
      withBackgroundPaseo: (work) => work(paseo.api),
      home: () => dir, platform: "linux", env: {},
    });
    try {
      expect(await coordinator.applyCatalogEdits(paseo.api, { provider: "codex" }))
        .toMatchObject({ status: "ok", written: true });
      expect(paseo.patches[0]?.providers.codex?.models).toEqual([{ id: "custom", label: "Custom" }]);
      expect(await coordinator.applyCatalogEdits(paseo.api, { provider: "codex" }))
        .toMatchObject({ status: "ok", written: false, counts: { changed: 0 } });
      expect(settings.state.status === "ready" && settings.state.values.providers.codex?.customModels)
        .toEqual([model]);
    } finally {
      await coordinator.dispose();
    }
  });

  it("previews read-only, caches lastResults, pushes live snapshots, and manual sync applies even when autoSyncMode is off", async () => {
    const dir = await makeTempDir();
    const claudeFile = join(dir, "claude-settings.json");
    await writeFile(
      claudeFile,
      JSON.stringify({
        model: "claude-opus-5",
        modelPicker: {
          options: [{ model: "claude-opus-5", label: "Opus 5" }],
        },
      }),
    );

    const settings = new FakeSettingsStore({
      autoSyncMode: "off",
      providers: {
        claude: { enabled: true, sourceFormat: "claude-settings", sourcePath: claudeFile },
        codex: { enabled: false },
      },
    });
    const paseo = new FakePaseo({
      providers: {
        claude: {
          models: [{ id: "old-model", label: "Old" }],
          additionalModels: [{ id: "legacy-overlay", label: "Legacy" }],
        },
      },
    });
    const watches = new FakeWatchHub();
    const snapshots: StatusSnapshot[] = [];
    const controller = new AbortController();

    const coordinator = createSyncCoordinator({
      readSettings: settings.read,
      subscribeSettings: settings.subscribe,
      withBackgroundPaseo: (work) => work(paseo.api),
      watch: watches.watch,
      home: () => dir,
      platform: "linux",
      env: {},
      timings: { debounceMs: 5, stabilityCheckMs: 5, retryDelaysMs: [10], providerRefreshMs: 60_000, providerRefreshRetryMs: [10] },
    });

    coordinator.subscribe(
      paseo.api,
      async (snap) => {
        snapshots.push(snap);
      },
      controller.signal,
    );
    await flush(30);
    expect(snapshots.length).toBeGreaterThanOrEqual(1);

    // Preview is strictly read-only.
    const preview = await coordinator.preview(paseo.api, { provider: "claude" });
    expect(preview.results).toHaveLength(1);
    expect(preview.results[0]).toMatchObject({
      status: "ok",
      provider: "claude",
      counts: { added: 1, changed: 0, removed: 2, unchanged: 0 },
      clearsAdditionalModels: true,
    });
    expect(paseo.patches).toHaveLength(0);

    // Status reflects cached preview result & catalogVersion = 0.
    const statusAfterPreview = await coordinator.status(paseo.api);
    expect(statusAfterPreview.catalogVersion).toBe(0);
    expect(statusAfterPreview.lastResults?.claude?.kind).toBe("preview");
    expect(watches.created).toHaveLength(0);

    // Manual sync applies even though autoSyncMode === "off" (ADR-0004).
    const sync = await coordinator.sync(paseo.api, { provider: "claude" });
    expect(sync.dryRun).toBe(false);
    expect(sync.results[0]).toMatchObject({
      status: "ok",
      provider: "claude",
      written: true,
    });
    expect(paseo.patches).toHaveLength(1);
    expect(paseo.config.providers?.claude?.models).toEqual([
      { id: "claude-opus-5", label: "Opus 5", isDefault: true },
    ]);
    expect(paseo.config.providers?.claude?.additionalModels).toEqual([]);

    await flush(30);
    const statusAfterSync = await coordinator.status(paseo.api);
    expect(statusAfterSync.catalogVersion).toBe(1);
    expect(statusAfterSync.lastResults?.claude?.kind).toBe("sync");
    expect(snapshots.at(-1)?.catalogVersion).toBe(1);

    controller.abort();
    await coordinator.dispose();
  });

  it("refuses stale write when source file changes between read and patch", async () => {
    const dir = await makeTempDir();
    const claudeFile = join(dir, "claude.json");
    await writeFile(claudeFile, JSON.stringify({ model: "m-initial" }));

    const settings = new FakeSettingsStore({
      autoSyncMode: "off",
      providers: { claude: { enabled: true, sourcePath: claudeFile } },
    });
    const paseo = new FakePaseo({ providers: {} });

    let stampCall = 0;
    const coordinator = createSyncCoordinator({
      readSettings: settings.read,
      subscribeSettings: settings.subscribe,
      withBackgroundPaseo: (work) => work(paseo.api),
      stamp: async () => `stamp-${++stampCall}`,
      home: () => dir,
      platform: "linux",
      env: {},
    });

    const sync = await coordinator.sync(paseo.api, { provider: "claude" });
    expect(sync.results[0]).toEqual({
      status: "skipped",
      provider: "claude",
      reason: { code: "source_changed_cancelled" },
    });
    expect(paseo.patches).toHaveLength(0);

    await coordinator.dispose();
  });

  it("incrementally reconciles watchers on settings updates without restarting unchanged providers or cross-strategy watchers", async () => {
    const dir = await makeTempDir();
    const claudeFile = join(dir, "claude.json");
    const codexFile = join(dir, "codex.json");
    const magpieFile = join(dir, "magpie-settings.json");
    await writeFile(claudeFile, JSON.stringify({ model: "c1" }));
    await writeFile(codexFile, JSON.stringify({ models: [{ slug: "x1" }] }));
    await writeFile(magpieFile, JSON.stringify({}));

    const settings = new FakeSettingsStore({
      autoSyncMode: "preview",
      autoRefreshEnabled: true,
      defaultRefreshIntervalSec: 0,
      providers: {
        claude: { enabled: true, sourceFormat: "claude-settings", sourcePath: claudeFile },
        codex: { enabled: true, sourceFormat: "codex", sourcePath: codexFile },
        antigravity: { enabled: true, strategy: "discovery-refresh", watchPaths: [magpieFile] },
      },
    });
    const paseo = new FakePaseo(
      { providers: {} },
      [
        { provider: "claude", available: true },
        { provider: "codex", available: true },
        { provider: "antigravity", available: true },
      ],
    );
    const watches = new FakeWatchHub();

    const coordinator = createSyncCoordinator({
      readSettings: settings.read,
      subscribeSettings: settings.subscribe,
      withBackgroundPaseo: (work) => work(paseo.api),
      watch: watches.watch,
      home: () => dir,
      platform: "linux",
      env: {},
      timings: { debounceMs: 5, stabilityCheckMs: 5, retryDelaysMs: [10], providerRefreshMs: 60_000, providerRefreshRetryMs: [10] },
    });

    coordinator.start();
    await flush(60);

    expect(watches.activeCount()).toBe(3);
    const claudeWatch = watches.created.find((w) => w.paths.includes(claudeFile))!;
    const codexWatch = watches.created.find((w) => w.paths.includes(codexFile))!;
    const agyWatch = watches.created.find((w) => w.paths.includes(magpieFile))!;
    expect(claudeWatch.closed).toBe(false);
    expect(codexWatch.closed).toBe(false);
    expect(agyWatch.closed).toBe(false);

    // Disable only codex -> claude AND antigravity watchers MUST remain open!
    settings.update({
      autoSyncMode: "preview",
      autoRefreshEnabled: true,
      defaultRefreshIntervalSec: 0,
      providers: {
        claude: { enabled: true, sourceFormat: "claude-settings", sourcePath: claudeFile },
        codex: { enabled: false, sourceFormat: "codex", sourcePath: codexFile },
        antigravity: { enabled: true, strategy: "discovery-refresh", watchPaths: [magpieFile] },
      },
    });
    await flush(60);

    expect(claudeWatch.closed).toBe(false);
    expect(agyWatch.closed).toBe(false);
    expect(codexWatch.closed).toBe(true);

    // Toggle autoRefreshEnabled off -> ONLY antigravity watcher closes, claude stays intact!
    settings.update({
      autoSyncMode: "preview",
      autoRefreshEnabled: false,
      defaultRefreshIntervalSec: 0,
      providers: {
        claude: { enabled: true, sourceFormat: "claude-settings", sourcePath: claudeFile },
        codex: { enabled: false, sourceFormat: "codex", sourcePath: codexFile },
        antigravity: { enabled: true, strategy: "discovery-refresh", watchPaths: [magpieFile] },
      },
    });
    await flush(60);

    expect(claudeWatch.closed).toBe(false);
    expect(agyWatch.closed).toBe(true);
    expect(watches.created.filter((w) => w.paths.includes(claudeFile))).toHaveLength(1);
    expect(paseo.patches).toHaveLength(0);

    await coordinator.dispose();
    expect(watches.activeCount()).toBe(0);
  });

  it("pauses background apply on empty source without deleting existing Paseo models", async () => {
    const dir = await makeTempDir();
    const claudeFile = join(dir, "empty-claude.json");
    await writeFile(claudeFile, JSON.stringify({}));

    const existingModels: PaseoModel[] = [{ id: "keep-me", label: "Keep Me" }];
    const settings = new FakeSettingsStore({
      autoSyncMode: "apply",
      providers: {
        claude: { enabled: true, sourcePath: claudeFile },
        codex: { enabled: false },
      },
    });
    const paseo = new FakePaseo({
      providers: { claude: { models: existingModels } },
    });
    const watches = new FakeWatchHub();

    const coordinator = createSyncCoordinator({
      readSettings: settings.read,
      subscribeSettings: settings.subscribe,
      withBackgroundPaseo: (work) => work(paseo.api),
      watch: watches.watch,
      home: () => dir,
      platform: "linux",
      env: {},
      timings: { debounceMs: 5, stabilityCheckMs: 5, retryDelaysMs: [10], providerRefreshMs: 60_000, providerRefreshRetryMs: [10] },
    });

    coordinator.start();
    await flush(80);

    expect(paseo.patches).toHaveLength(0);
    expect(paseo.config.providers?.claude?.models).toEqual(existingModels);

    const snapshot = await coordinator.status(paseo.api);
    const claude = snapshot.providers.find((p) => p.provider === "claude");
    expect(claude?.runtime.phase).toBe("paused");
    expect(claude?.runtime.diagnostic).toEqual({ code: "empty_source_paused" });

    await coordinator.dispose();
  });

  it("executes manual discovery-refresh, computes snapshot diff, handles errors, and skips file-sync providers", async () => {
    const dir = await makeTempDir();
    const settings = new FakeSettingsStore({
      autoSyncMode: "off",
      autoRefreshEnabled: false,
      providers: {
        copilot: { enabled: false },
      },
    });
    const paseo = new FakePaseo(
      { providers: {} },
      [
        { provider: "claude", available: true },
        { provider: "antigravity", available: true },
        { provider: "copilot", available: true },
      ],
    );

    paseo.snapshotEntries.antigravity = {
      provider: "antigravity",
      fetchedAt: "2026-12-07T10:00:00.000Z",
      models: [{ id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", isDefault: true }],
    };

    paseo.onRefresh = (providers) => {
      if (providers?.includes("antigravity")) {
        paseo.snapshotEntries.antigravity = {
          provider: "antigravity",
          fetchedAt: "2026-12-07T10:05:00.000Z",
          models: [
            { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", isDefault: true },
            { id: "claude-opus-5", label: "Opus 5" },
          ],
        };
      }
    };

    const coordinator = createSyncCoordinator({
      readSettings: settings.read,
      subscribeSettings: settings.subscribe,
      withBackgroundPaseo: (work) => work(paseo.api),
      home: () => dir,
      platform: "linux",
      env: {},
    });

    // Calling refresh on a file-sync provider skips cleanly.
    const wrongStrategy = await coordinator.refresh(paseo.api, { provider: "claude" });
    expect(wrongStrategy.results[0]).toEqual({
      status: "skipped",
      provider: "claude",
      reason: { code: "provider_not_discovery_refresh" },
    });

    // Calling refresh on antigravity refreshes snapshot and reports +1 added.
    const refreshed = await coordinator.refresh(paseo.api, { provider: "antigravity" });
    expect(paseo.refreshCalls).toEqual([["antigravity"]]);
    expect(refreshed.results[0]).toMatchObject({
      status: "ok",
      provider: "antigravity",
      triggeredBy: "manual",
      fetchedAt: "2026-12-07T10:05:00.000Z",
      counts: { added: 1, changed: 0, removed: 0, unchanged: 1 },
    });
    expect(
      refreshed.results[0]?.status === "ok" ? refreshed.results[0].maskedByStaticOverride : undefined,
    ).toBeUndefined();

    const snap = await coordinator.status(paseo.api);
    expect(snap.catalogVersion).toBe(1);
    expect(snap.lastResults?.antigravity?.kind).toBe("refresh");
    const agyStatus = snap.providers.find((p) => p.provider === "antigravity");
    expect(agyStatus?.runtime.phase).toBe("refreshed");
    expect(agyStatus?.runtime.paseoFetchedAt).toBe("2026-12-07T10:05:00.000Z");

    // Paseo returning an entry.error produces secret-free paseo_refresh_error diagnostic.
    paseo.onRefresh = () => {
      paseo.snapshotEntries.antigravity = {
        provider: "antigravity",
        error: "upstream secret token leak should not cross wire",
        models: [],
      };
    };
    const errored = await coordinator.refresh(paseo.api, { provider: "antigravity" });
    expect(errored.results[0]).toEqual({
      status: "error",
      provider: "antigravity",
      error: { code: "paseo_refresh_error", params: { provider: "antigravity" } },
    });

    await coordinator.dispose();
  });

  it("clears static override cleanly without modifying command or env, optionally runs post-clear refresh, and resumes paused watcher", async () => {
    const dir = await makeTempDir();
    const magpieFile = join(dir, "magpie-settings.json");
    await writeFile(magpieFile, JSON.stringify({ v: 1 }));

    const settings = new FakeSettingsStore({
      autoRefreshEnabled: true,
      defaultRefreshIntervalSec: 0,
      providers: {
        antigravity: { strategy: "discovery-refresh", enabled: true, watchPaths: [magpieFile] },
      },
    });
    const paseo = new FakePaseo(
      {
        providers: {
          antigravity: {
            command: ["node", "/opt/magpie/adapter.js"],
            env: { MAGPIE_SECRET: "keep-intact" },
            models: [{ id: "stale-static", label: "Stale Static" }],
            additionalModels: [{ id: "stale-overlay", label: "Stale Overlay" }],
          },
        },
      },
      [{ provider: "antigravity", available: true }],
    );
    paseo.onRefresh = () => {
      paseo.snapshotEntries.antigravity = {
        provider: "antigravity",
        fetchedAt: "2026-12-07T12:00:00.000Z",
        models: [{ id: "live-model", label: "Live Model", isDefault: true }],
      };
    };

    const watches = new FakeWatchHub();
    const coordinator = createSyncCoordinator({
      readSettings: settings.read,
      subscribeSettings: settings.subscribe,
      withBackgroundPaseo: (work) => work(paseo.api),
      watch: watches.watch,
      home: () => dir,
      platform: "linux",
      env: {},
      timings: { debounceMs: 5, stabilityCheckMs: 5, retryDelaysMs: [10], providerRefreshMs: 60_000, providerRefreshRetryMs: [10] },
    });

    coordinator.start();
    await flush(60);

    // Static override masking pauses background discovery and creates 0 watchers.
    expect(watches.activeCount()).toBe(0);
    expect(paseo.refreshCalls).toHaveLength(0);
    const maskedStatus = await coordinator.status(paseo.api);
    const agyMasked = maskedStatus.providers.find((p) => p.provider === "antigravity");
    expect(agyMasked?.staticOverrideMasking).toBe(true);
    expect(agyMasked?.runtime.phase).toBe("paused");
    expect(agyMasked?.runtime.diagnostic).toEqual({
      code: "static_override_masking",
      params: { provider: "antigravity", count: 1 },
    });

    // Manual refresh while masked still executes and flags maskedByStaticOverride: true.
    const manualWhileMasked = await coordinator.refresh(paseo.api, { provider: "antigravity" });
    expect(manualWhileMasked.results[0]).toMatchObject({
      status: "ok",
      provider: "antigravity",
      maskedByStaticOverride: true,
    });

    // Clear override with post-clear refresh.
    const cleared = await coordinator.clearOverride(paseo.api, {
      provider: "antigravity",
      refresh: true,
    });
    expect(cleared).toMatchObject({
      status: "ok",
      provider: "antigravity",
      written: true,
      clearedModelsCount: 1,
      clearedAdditionalCount: 1,
      refreshResult: {
        status: "ok",
        provider: "antigravity",
        counts: { added: 0, changed: 0, removed: 0, unchanged: 1 },
      },
    });
    expect(
      cleared.status === "ok" && cleared.refreshResult?.status === "ok"
        ? cleared.refreshResult.maskedByStaticOverride
        : undefined,
    ).toBeUndefined();

    // Command & env MUST remain completely untouched!
    expect(paseo.config.providers?.antigravity).toEqual({
      command: ["node", "/opt/magpie/adapter.js"],
      env: { MAGPIE_SECRET: "keep-intact" },
      models: [],
      additionalModels: [],
    });

    // Watcher resumes automatically and cached refresh result is preserved!
    await flush(60);
    expect(watches.activeCount()).toBe(1);
    const resumedStatus = await coordinator.status(paseo.api);
    expect(resumedStatus.providers.find((p) => p.provider === "antigravity")?.staticOverrideMasking).toBe(false);
    expect(resumedStatus.lastResults?.antigravity?.kind).toBe("refresh");

    // Calling clearOverride again is a no-op with written: false.
    const secondClear = await coordinator.clearOverride(paseo.api, {
      provider: "antigravity",
      refresh: false,
    });
    expect(secondClear).toMatchObject({
      status: "ok",
      provider: "antigravity",
      written: false,
      clearedModelsCount: 0,
      clearedAdditionalCount: 0,
    });

    await coordinator.dispose();
  });

  it("ignores idle discovery watch reattach events, refreshes on real watch file change, and schedules periodic refreshes", async () => {
    const dir = await makeTempDir();
    const magpieFile = join(dir, "magpie-settings.json");
    await writeFile(magpieFile, JSON.stringify({ rev: 1 }));

    const settings = new FakeSettingsStore({
      autoRefreshEnabled: true,
      defaultRefreshIntervalSec: 0,
      providers: {
        antigravity: { strategy: "discovery-refresh", enabled: true, watchPaths: [magpieFile] },
      },
    });
    const paseo = new FakePaseo(
      { providers: {} },
      [{ provider: "antigravity", available: true }],
    );
    const watches = new FakeWatchHub();

    const coordinator = createSyncCoordinator({
      readSettings: settings.read,
      subscribeSettings: settings.subscribe,
      withBackgroundPaseo: (work) => work(paseo.api),
      watch: watches.watch,
      home: () => dir,
      platform: "linux",
      env: {},
      timings: {
        debounceMs: 5,
        stabilityCheckMs: 5,
        retryDelaysMs: [10],
        providerRefreshMs: 60_000,
        providerRefreshRetryMs: [10],
        refreshIntervalUnitMs: 1, // 60 sec * 1ms = 60ms for fast periodic test!
        refreshStaggerMs: 0,
      },
    });

    coordinator.start();
    await flush(50);
    expect(watches.activeCount()).toBe(1);
    expect(paseo.refreshCalls).toHaveLength(0);

    // Idle reattach trigger without file content/mtime change MUST NOT call providers.refresh!
    watches.created[0]!.trigger();
    await flush(50);
    expect(paseo.refreshCalls).toHaveLength(0);

    // Real file change MUST trigger debounced refresh!
    await writeFile(magpieFile, JSON.stringify({ rev: 2, added: "new-model-entry" }));
    watches.created[0]!.trigger();
    await flush(80);
    expect(paseo.refreshCalls).toEqual([["antigravity"]]);

    // Enable periodic interval (60 units * 1ms = 60ms) -> schedules automatic periodic refresh.
    settings.update({
      autoRefreshEnabled: true,
      defaultRefreshIntervalSec: 60,
      providers: {
        antigravity: { strategy: "discovery-refresh", enabled: true, watchPaths: [magpieFile] },
      },
    });
    await flush(140);
    expect(paseo.refreshCalls.length).toBeGreaterThanOrEqual(2);

    const status = await coordinator.status(paseo.api);
    expect(status.providers.find((p) => p.provider === "antigravity")?.runtime.nextRefreshAt).toBeDefined();

    await coordinator.dispose();
  });

  it("does not block file-sync preview while a slow discovery-refresh is in flight", async () => {
    const dir = await makeTempDir();
    const claudeFile = join(dir, "claude.json");
    await writeFile(claudeFile, JSON.stringify({ model: "c-fast" }));

    const settings = new FakeSettingsStore({
      autoSyncMode: "off",
      autoRefreshEnabled: false,
      providers: {
        claude: { enabled: true, sourcePath: claudeFile },
        antigravity: { enabled: true, strategy: "discovery-refresh" },
      },
    });
    const paseo = new FakePaseo(
      { providers: {} },
      [
        { provider: "claude", available: true },
        { provider: "antigravity", available: true },
      ],
    );

    let releaseRefresh!: () => void;
    let refreshStarted!: () => void;
    const refreshStartedPromise = new Promise<void>((resolve) => {
      refreshStarted = resolve;
    });
    paseo.onRefresh = async () => {
      refreshStarted();
      await new Promise<void>((resolve) => {
        releaseRefresh = resolve;
      });
    };

    const coordinator = createSyncCoordinator({
      readSettings: settings.read,
      subscribeSettings: settings.subscribe,
      withBackgroundPaseo: (work) => work(paseo.api),
      home: () => dir,
      platform: "linux",
      env: {},
    });

    const slowRefresh = coordinator.refresh(paseo.api, { provider: "antigravity" });
    await refreshStartedPromise;

    // Preview on claude must resolve immediately even while antigravity refresh is blocked!
    const fastPreview = await coordinator.preview(paseo.api, { provider: "claude" });
    expect(fastPreview.results[0]).toMatchObject({ status: "ok", provider: "claude" });

    releaseRefresh();
    const refreshResult = await slowRefresh;
    expect(refreshResult.results[0]).toMatchObject({ status: "ok", provider: "antigravity" });

    await coordinator.dispose();
  });

  it("isolates host discovery failures into discoveryError without overwriting provider runtime phases", async () => {
    const dir = await makeTempDir();
    const claudeFile = join(dir, "claude.json");
    await writeFile(claudeFile, JSON.stringify({ model: "c1" }));

    const settings = new FakeSettingsStore({
      autoSyncMode: "preview",
      providers: { claude: { enabled: true, sourcePath: claudeFile }, codex: { enabled: false } },
    });
    const paseo = new FakePaseo();
    const watches = new FakeWatchHub();

    const coordinator = createSyncCoordinator({
      readSettings: settings.read,
      subscribeSettings: settings.subscribe,
      withBackgroundPaseo: (work) => work(paseo.api),
      watch: watches.watch,
      home: () => dir,
      platform: "linux",
      env: {},
      timings: { debounceMs: 5, stabilityCheckMs: 5, retryDelaysMs: [10], providerRefreshMs: 25, providerRefreshRetryMs: [25] },
    });

    coordinator.start();
    await flush(50);

    const pushed: StatusSnapshot[] = [];
    const controller = new AbortController();
    coordinator.subscribe(
      paseo.api,
      async (snap) => {
        pushed.push(snap);
      },
      controller.signal,
    );
    await flush(20);

    paseo.listAvailableError = new Error("daemon busy");
    await flush(70);

    const latest = pushed.at(-1);
    expect(latest?.discoveryError).toBeDefined();
    const claude = latest?.providers.find((p) => p.provider === "claude");
    expect(claude?.runtime.phase).not.toBe("error");

    controller.abort();
    await coordinator.dispose();
  });

  it("clears cached lastResults in autoSyncMode off when sourcePath changes or provider is disabled", async () => {
    const dir = await makeTempDir();
    const fileA = join(dir, "claude-a.json");
    const fileB = join(dir, "claude-b.json");
    await writeFile(fileA, JSON.stringify({ model: "model-a" }));
    await writeFile(fileB, JSON.stringify({ model: "model-b" }));

    const settings = new FakeSettingsStore({
      autoSyncMode: "off",
      providers: {
        claude: { enabled: true, sourceFormat: "claude-settings", sourcePath: fileA },
      },
    });
    const paseo = new FakePaseo();

    const coordinator = createSyncCoordinator({
      readSettings: settings.read,
      subscribeSettings: settings.subscribe,
      withBackgroundPaseo: (work) => work(paseo.api),
      home: () => dir,
      platform: "linux",
      env: {},
    });
    coordinator.start();
    await flush(20);

    await coordinator.preview(paseo.api, { provider: "claude" });
    const afterPreview = await coordinator.status(paseo.api);
    expect(afterPreview.lastResults?.claude?.kind).toBe("preview");

    settings.update({
      autoSyncMode: "off",
      providers: {
        claude: { enabled: true, sourceFormat: "claude-settings", sourcePath: fileB },
      },
    });
    const afterPathChange = await coordinator.status(paseo.api);
    expect(afterPathChange.lastResults?.claude).toBeUndefined();

    await coordinator.preview(paseo.api, { provider: "claude" });
    expect((await coordinator.status(paseo.api)).lastResults?.claude).toBeDefined();

    settings.update({
      autoSyncMode: "off",
      providers: {
        claude: { enabled: false, sourceFormat: "claude-settings", sourcePath: fileB },
      },
    });
    expect((await coordinator.status(paseo.api)).lastResults?.claude).toBeUndefined();

    await coordinator.dispose();
  });

  it("includes path param on unexpected file_read_failed errors and stops watching cleanly when Paseo disables a provider", async () => {
    const dir = await makeTempDir();
    const claudeFile = join(dir, "claude.json");
    await writeFile(claudeFile, JSON.stringify({ model: "c1" }));

    const settings = new FakeSettingsStore({
      autoSyncMode: "preview",
      providers: { claude: { enabled: true, sourcePath: claudeFile }, codex: { enabled: false } },
    });
    const paseo = new FakePaseo();
    const watches = new FakeWatchHub();
    let backgroundConnections = 0;

    const coordinator = createSyncCoordinator({
      readSettings: settings.read,
      subscribeSettings: settings.subscribe,
      withBackgroundPaseo: (work) => {
        backgroundConnections += 1;
        return work(paseo.api);
      },
      watch: watches.watch,
      stamp: async () => {
        throw new Error("boom");
      },
      home: () => dir,
      platform: "linux",
      env: {},
      timings: { debounceMs: 5, stabilityCheckMs: 5, retryDelaysMs: [10], providerRefreshMs: 60_000, providerRefreshRetryMs: [10] },
    });

    const syncErr = await coordinator.sync(paseo.api, { provider: "claude" });
    expect(syncErr.results[0]).toEqual({
      status: "error",
      provider: "claude",
      error: { code: "file_read_failed", params: { path: claudeFile } },
    });
    await coordinator.dispose();

    backgroundConnections = 0;
    const watches2 = new FakeWatchHub();
    const coordinator2 = createSyncCoordinator({
      readSettings: settings.read,
      subscribeSettings: settings.subscribe,
      withBackgroundPaseo: (work) => {
        backgroundConnections += 1;
        return work(paseo.api);
      },
      watch: watches2.watch,
      home: () => dir,
      platform: "linux",
      env: {},
      timings: { debounceMs: 10, stabilityCheckMs: 5, retryDelaysMs: [10], providerRefreshMs: 60_000, providerRefreshRetryMs: [10] },
    });

    coordinator2.start();
    await flush(60);
    expect(watches2.activeCount()).toBe(1);
    const watcher = watches2.created[0]!;

    paseo.config = { providers: { claude: { enabled: false } } };
    await writeFile(claudeFile, JSON.stringify({ model: "c2" }));
    const beforeTrigger = backgroundConnections;
    watcher.trigger();
    await flush(120);

    expect(watcher.closed).toBe(true);
    expect(watches2.activeCount()).toBe(0);
    expect(backgroundConnections - beforeTrigger).toBeLessThanOrEqual(2);

    await coordinator2.dispose();
  });

  it("applies dedup, custom sort, and thinking defaults on file-sync and exposes provider modes in status()", async () => {
    const dir = await makeTempDir();
    const modelsFile = join(dir, "custom-models.json");
    await writeFile(
      modelsFile,
      JSON.stringify({
        models: [
          {
            id: "zeta",
            label: "Zeta",
            thinkingOptions: [
              { id: "low", label: "Low" },
              { id: "high", label: "High", isDefault: true },
            ],
          },
          {
            id: "alpha",
            label: "Alpha",
            thinkingOptions: [
              { id: "medium", label: "Medium", isDefault: true },
              { id: "max", label: "Max" },
            ],
          },
          { id: "zeta", label: "Duplicate Zeta", isDefault: true },
        ],
      }),
    );

    const settings = new FakeSettingsStore({
      autoSyncMode: "off",
      providers: {
        claude: {
          enabled: true,
          strategy: "file-sync",
          sourceFormat: "paseo-models-json",
          sourcePath: modelsFile,
          modelSortMode: "custom",
          modelOrder: ["alpha", "zeta"],
          modelThinkingDefaults: { alpha: "max", zeta: "low" },
          defaultModeId: "plan",
        },
      },
    });
    const paseo = new FakePaseo();
    paseo.snapshotEntries.claude = {
      provider: "claude",
      modes: [
        { id: "default", label: "Default" },
        { id: "plan", label: "Plan", description: "Read-only plan mode" },
      ],
      defaultModeId: "default",
      models: [],
    };

    const coordinator = createSyncCoordinator({
      readSettings: settings.read,
      subscribeSettings: settings.subscribe,
      withBackgroundPaseo: (work) => work(paseo.api),
      home: () => dir,
      platform: "linux",
      env: {},
    });
    coordinator.start();
    await flush(20);

    const status = await coordinator.status(paseo.api);
    const claudeStatus = status.providers.find((p) => p.provider === "claude");
    expect(claudeStatus?.modes).toEqual([
      { id: "default", label: "Default" },
      { id: "plan", label: "Plan", description: "Read-only plan mode" },
    ]);
    expect(claudeStatus?.builtinDefaultModeId).toBe("default");

    const preview = await coordinator.preview(paseo.api, { provider: "claude" });
    const previewRes = preview.results[0];
    expect(previewRes?.status).toBe("ok");
    if (previewRes?.status === "ok") {
      expect(previewRes.dedupedCount).toBe(1);
      expect(previewRes.models.map((item) => item.model.id)).toEqual(["alpha", "zeta"]);
      expect(previewRes.models[0]?.model.thinkingOptions).toEqual([
        { id: "medium", label: "Medium" },
        { id: "max", label: "Max", isDefault: true },
      ]);
      expect(previewRes.models[1]?.model.isDefault).toBe(true);
      expect(previewRes.models[1]?.model.thinkingOptions).toEqual([
        { id: "low", label: "Low", isDefault: true },
        { id: "high", label: "High" },
      ]);
    }

    const synced = await coordinator.sync(paseo.api, { provider: "claude" });
    expect(synced.results[0]).toMatchObject({ status: "ok", written: true, dedupedCount: 1 });
    const writtenModels = paseo.config.providers?.claude?.models as PaseoModel[] | undefined;
    expect(writtenModels?.map((m) => m.id)).toEqual(["alpha", "zeta"]);

    // Changing modelSortMode clears stale cached lastResults for claude.
    settings.update({
      autoSyncMode: "off",
      providers: {
        claude: {
          enabled: true,
          strategy: "file-sync",
          sourceFormat: "paseo-models-json",
          sourcePath: modelsFile,
          modelSortMode: "label-asc",
          defaultModeId: "plan",
        },
      },
    });
    expect((await coordinator.status(paseo.api)).lastResults?.claude).toBeUndefined();

    await coordinator.dispose();
  });

  it("supports applyCatalogEdits on providers without local file sources (e.g. codex-direct adding gpt-6.3-astra, hiding, restoring, deleting) without touching command/env", async () => {
    const dir = await makeTempDir();
    const astra: PaseoModel = {
      id: "gpt-6.3-astra",
      label: "GPT-6.3 Astra",
      description: "Frontier reasoning model",
      thinkingOptions: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium", isDefault: true },
        { id: "high", label: "High" },
        { id: "xhigh", label: "Extra High" },
        { id: "max", label: "Max" },
      ],
    };
    const existingCodex: PaseoModel = { id: "gpt-5.4", label: "GPT-5.4", isDefault: true };
    const existingMini: PaseoModel = { id: "gpt-5.3-codex", label: "GPT-5.3 Codex" };

    const paseo = new FakePaseo(
      {
        providers: {
          "codex-direct": {
            extends: "codex",
            label: "Codex Direct",
            command: ["codex", "-c", "model_provider=direct"],
            env: { OPENAI_API_KEY: "sk-secret-value" },
            models: [existingCodex, existingMini],
          },
        },
      },
      [{ provider: "codex-direct", available: true }],
    );

    const settings = new FakeSettingsStore({
      autoSyncMode: "off",
      providers: {
        "codex-direct": {
          customModels: [astra],
          excludedModels: [existingMini],
        },
      },
    });

    const coordinator = createSyncCoordinator({
      readSettings: settings.read,
      subscribeSettings: settings.subscribe,
      withBackgroundPaseo: (work) => work(paseo.api),
      home: () => dir,
      platform: "linux",
      env: {},
    });

    // 1. Add gpt-6.3-astra and hide gpt-5.3-codex on codex-direct (sourceOrigin: unresolved).
    const applied = await coordinator.applyCatalogEdits(paseo.api, { provider: "codex-direct" });
    expect(applied.status).toBe("ok");
    if (applied.status !== "ok") return;
    expect(applied.written).toBe(true);
    expect(applied.counts).toMatchObject({ added: 1, removed: 1, unchanged: 1 });
    expect((paseo.config.providers?.["codex-direct"]?.models as PaseoModel[]).map((m) => m.id)).toEqual([
      "gpt-5.4",
      "gpt-6.3-astra",
    ]);
    // Security invariant: never touch command/args/env.
    expect(paseo.config.providers?.["codex-direct"]?.env).toEqual({
      OPENAI_API_KEY: "sk-secret-value",
    });
    expect(paseo.config.providers?.["codex-direct"]?.command).toEqual([
      "codex",
      "-c",
      "model_provider=direct",
    ]);

    // 2. Restore hidden model immediately without needing upstream re-fetch.
    settings.update({
      autoSyncMode: "off",
      providers: {
        "codex-direct": {
          customModels: [astra],
        },
      },
    });
    const restored = await coordinator.applyCatalogEdits(paseo.api, {
      provider: "codex-direct",
      restoreModels: [existingMini],
    });
    expect(restored.status).toBe("ok");
    expect((paseo.config.providers?.["codex-direct"]?.models as PaseoModel[]).map((m) => m.id)).toEqual([
      "gpt-5.4",
      "gpt-6.3-astra",
      "gpt-5.3-codex",
    ]);

    // 3. Delete custom model directly via removeModelIds.
    settings.update({ autoSyncMode: "off", providers: {} });
    const deleted = await coordinator.applyCatalogEdits(paseo.api, {
      provider: "codex-direct",
      removeModelIds: ["gpt-6.3-astra"],
    });
    expect(deleted.status).toBe("ok");
    expect((paseo.config.providers?.["codex-direct"]?.models as PaseoModel[]).map((m) => m.id)).toEqual([
      "gpt-5.4",
      "gpt-5.3-codex",
    ]);

    // 4. Disabled provider in Paseo is safely skipped.
    paseo.config.providers!["codex-direct"]!.enabled = false;
    const skipped = await coordinator.applyCatalogEdits(paseo.api, { provider: "codex-direct" });
    expect(skipped).toEqual({
      status: "skipped",
      provider: "codex-direct",
      reason: { code: "provider_disabled_in_paseo" },
    });

    await coordinator.dispose();
  });

  it("merges customModels and filters excludedModels consistently during file-sync preview and sync", async () => {
    const dir = await makeTempDir();
    const modelsFile = join(dir, "models.json");
    await writeFile(
      modelsFile,
      JSON.stringify({
        models: [
          { id: "upstream-keep", label: "Upstream Keep", isDefault: true },
          { id: "upstream-hide", label: "Upstream Hide" },
        ],
      }),
    );

    const customModel: PaseoModel = { id: "manual-model", label: "Manual Model" };
    const settings = new FakeSettingsStore({
      autoSyncMode: "off",
      providers: {
        claude: {
          enabled: true,
          strategy: "file-sync",
          sourceFormat: "paseo-models-json",
          sourcePath: modelsFile,
          customModels: [customModel],
          excludedModels: [{ id: "upstream-hide", label: "Upstream Hide" }],
        },
      },
    });
    const paseo = new FakePaseo();

    const coordinator = createSyncCoordinator({
      readSettings: settings.read,
      subscribeSettings: settings.subscribe,
      withBackgroundPaseo: (work) => work(paseo.api),
      home: () => dir,
      platform: "linux",
      env: {},
    });

    const synced = await coordinator.sync(paseo.api, { provider: "claude" });
    expect(synced.results[0]).toMatchObject({ status: "ok", written: true });
    expect((paseo.config.providers?.claude?.models as PaseoModel[]).map((m) => m.id)).toEqual([
      "upstream-keep",
      "manual-model",
    ]);

    // Subsequent syncs keep upstream-hide excluded and manual-model present.
    const secondSync = await coordinator.sync(paseo.api, { provider: "claude" });
    expect(secondSync.results[0]).toMatchObject({ status: "ok", written: false });

    await coordinator.dispose();
  });
});

describe("Codex Direct manual upstream refresh", () => {
  it("refreshes through Direct even while unavailable and reads the newly published catalog", async () => {
    const settings = new FakeSettingsStore({ autoRefreshEnabled: true });
    const paseo = new FakePaseo({ providers: { "codex-direct": {
      extends: "codex", enabled: false, description: "Managed by the Codex Direct plugin",
      command: ["C:\\Tools\\codex.exe", "-c", 'model_provider="OpenAI"'], models: [],
    } } });
    let refreshes = 0;
    const coordinator = createSyncCoordinator({
      readSettings: settings.read, subscribeSettings: settings.subscribe,
      withBackgroundPaseo: async (work) => work(paseo.api),
      refreshCodexDirectCatalog: async () => {
        refreshes += 1;
        paseo.config.providers!["codex-direct"]!.enabled = true;
        paseo.config.providers!["codex-direct"]!.models = [{ id: "new", label: "New", isDefault: true }];
        return { available: true, error: null, models: [{ id: "new", label: "New" }] };
      },
    });
    try {
      coordinator.start();
      await flush();
      expect(refreshes).toBe(0);
      const result = await coordinator.refresh(paseo.api, { provider: "codex-direct" });
      expect(result.results).toMatchObject([{ status: "ok", provider: "codex-direct", counts: { added: 1 }, triggeredBy: "manual" }]);
      expect(refreshes).toBe(1);
      expect(paseo.refreshCalls).toEqual([]);
      expect(paseo.patches).toEqual([]);
      expect((await coordinator.status(paseo.api)).providers.find(p => p.provider === "codex-direct")?.runtime.phase).toBe("refreshed");
      await flush();
      expect(refreshes).toBe(1);
    } finally { await coordinator.dispose(); }
  });

  it("reports a failed upstream refresh without falling back to generic discovery", async () => {
    const settings = new FakeSettingsStore();
    const paseo = new FakePaseo({ providers: { "codex-direct": {
      extends: "codex", description: "Managed by the Codex Direct plugin", command: ["codex"],
    } } });
    const coordinator = createSyncCoordinator({
      readSettings: settings.read, subscribeSettings: settings.subscribe,
      withBackgroundPaseo: async (work) => work(paseo.api),
      refreshCodexDirectCatalog: async () => ({ available: false, error: "Upstream unavailable", models: [] }),
    });
    try {
      const result = await coordinator.refresh(paseo.api, { provider: "codex-direct" });
      expect(result.results).toMatchObject([{ status: "error", provider: "codex-direct", error: { code: "codex_direct_refresh_failed" } }]);
      expect(paseo.refreshCalls).toEqual([]);
    } finally { await coordinator.dispose(); }
  });
});
