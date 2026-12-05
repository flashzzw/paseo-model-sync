import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PaseoModel } from "../shared/model";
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
  listAvailableError: Error | null = null;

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

  it("incrementally reconciles watchers on settings updates without restarting unchanged providers", async () => {
    const dir = await makeTempDir();
    const claudeFile = join(dir, "claude.json");
    const codexFile = join(dir, "codex.json");
    await writeFile(claudeFile, JSON.stringify({ model: "c1" }));
    await writeFile(codexFile, JSON.stringify({ models: [{ slug: "x1" }] }));

    const settings = new FakeSettingsStore({
      autoSyncMode: "preview",
      providers: {
        claude: { enabled: true, sourceFormat: "claude-settings", sourcePath: claudeFile },
        codex: { enabled: true, sourceFormat: "codex", sourcePath: codexFile },
      },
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
      timings: { debounceMs: 5, stabilityCheckMs: 5, retryDelaysMs: [10], providerRefreshMs: 60_000, providerRefreshRetryMs: [10] },
    });

    coordinator.start();
    await flush(60);

    expect(watches.activeCount()).toBe(2);
    const claudeWatch = watches.created.find((w) => w.paths.includes(claudeFile))!;
    const codexWatch = watches.created.find((w) => w.paths.includes(codexFile))!;
    expect(claudeWatch.closed).toBe(false);
    expect(codexWatch.closed).toBe(false);

    // Disable only codex -> claude watcher MUST remain open and NOT be recreated!
    settings.update({
      autoSyncMode: "preview",
      providers: {
        claude: { enabled: true, sourceFormat: "claude-settings", sourcePath: claudeFile },
        codex: { enabled: false, sourceFormat: "codex", sourcePath: codexFile },
      },
    });
    await flush(60);

    expect(claudeWatch.closed).toBe(false);
    expect(codexWatch.closed).toBe(true);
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

    // Inject transient daemon discovery error.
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

    // Switching sourcePath while autoSyncMode is "off" must drop stale preview immediately.
    settings.update({
      autoSyncMode: "off",
      providers: {
        claude: { enabled: true, sourceFormat: "claude-settings", sourcePath: fileB },
      },
    });
    const afterPathChange = await coordinator.status(paseo.api);
    expect(afterPathChange.lastResults?.claude).toBeUndefined();

    // Preview fileB, then disable claude -> must drop cached result too.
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

    // Unexpected throw during manual sync must include path param on file_read_failed.
    const syncErr = await coordinator.sync(paseo.api, { provider: "claude" });
    expect(syncErr.results[0]).toEqual({
      status: "error",
      provider: "claude",
      error: { code: "file_read_failed", params: { path: claudeFile } },
    });
    await coordinator.dispose();

    // Now test auto-sync reconciliation when Paseo externally disables a watched provider (no 1s spin loop!).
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

    // Externally disable claude in Paseo config, then trigger watch event.
    paseo.config = { providers: { claude: { enabled: false } } };
    await writeFile(claudeFile, JSON.stringify({ model: "c2" }));
    const beforeTrigger = backgroundConnections;
    watcher.trigger();
    await flush(120);

    // Watcher must have been reconciled & closed after 1 check, NOT spinning every 10ms.
    expect(watcher.closed).toBe(true);
    expect(watches2.activeCount()).toBe(0);
    expect(backgroundConnections - beforeTrigger).toBeLessThanOrEqual(2);

    await coordinator2.dispose();
  });
});
