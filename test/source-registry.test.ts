import { describe, expect, it } from "vitest";
import { modelSyncSettings } from "../shared/settings";
import { createSourceRegistry } from "../server/sources/registry";

describe("SourceRegistry (dual-strategy)", () => {
  const registry = createSourceRegistry();

  it("exposes all 7 built-in source format descriptors", () => {
    expect(registry.formats().map((f) => f.id)).toEqual([
      "claude-settings",
      "codex",
      "opencode",
      "pi",
      "omp",
      "antigravity-magpie",
      "paseo-models-json",
    ]);
  });

  it("assigns file-sync to local-file built-ins/extends and discovery-refresh to antigravity, copilot, ACP, and plugin providers", () => {
    const bindings = registry.resolveProviders({
      home: "/home/tester",
      platform: "linux",
      env: {},
      preferences: modelSyncSettings.schema.parse({}),
      availableProviders: [
        { provider: "claude", available: true },
        { provider: "codex", available: true },
        { provider: "opencode", available: true },
        { provider: "pi", available: false },
        { provider: "omp", available: true },
        { provider: "copilot", available: true },
        { provider: "agy-any", available: true },
      ],
      configProviders: {
        "claude-work": { extends: "claude", label: "Claude Work", order: 1 },
        antigravity: { extends: "acp", label: "Antigravity" },
        "my-acp": { extends: "acp", label: "Custom ACP" },
        "codex-disabled": { extends: "codex", enabled: false },
      },
    });

    // Deterministic order: explicit numeric order first, then built-in order, then alphabetical.
    expect([...bindings.keys()]).toEqual([
      "claude-work",
      "claude",
      "codex",
      "opencode",
      "pi",
      "omp",
      "copilot",
      "agy-any",
      "antigravity",
      "codex-disabled",
      "my-acp",
    ]);

    expect(bindings.get("claude-work")?.status).toMatchObject({
      provider: "claude-work",
      baseProvider: "claude",
      label: "Claude Work",
      strategy: "file-sync",
      defaultStrategy: "file-sync",
      strategyOrigin: "auto",
      syncable: true,
      sourceFormat: "claude-settings",
      sourceFormatOrigin: "auto",
      enabled: true,
      disabledInPaseo: false,
      staticOverrideMasking: false,
    });

    expect(bindings.get("pi")?.status).toMatchObject({
      strategy: "file-sync",
      sourceFormat: "pi",
      syncable: true,
      availableInPaseo: false,
      disabledInPaseo: false,
      defaultEnabled: false,
      enabled: false,
    });

    expect(bindings.get("copilot")?.status).toMatchObject({
      strategy: "discovery-refresh",
      defaultStrategy: "discovery-refresh",
      strategyOrigin: "auto",
      syncable: false,
      sourceOrigin: "none",
      enabled: true,
      watchPaths: [],
      watchPathsOrigin: "none",
    });
    expect(bindings.get("copilot")?.status.sourceFormat).toBeUndefined();

    expect(bindings.get("antigravity")?.status).toMatchObject({
      strategy: "discovery-refresh",
      defaultStrategy: "discovery-refresh",
      strategyOrigin: "auto",
      syncable: false,
      sourceOrigin: "none",
      enabled: true,
      watchPathsOrigin: "default",
      watchPaths: [
        "/home/tester/.gemini/antigravity-cli/magpie-settings.json",
        "/home/tester/.paseo/plugin-data/agy-magpie/adapter.json",
      ],
    });

    expect(bindings.get("agy-any")?.status).toMatchObject({
      strategy: "discovery-refresh",
      defaultStrategy: "discovery-refresh",
      syncable: false,
      enabled: true,
      watchPaths: [],
    });

    expect(bindings.get("my-acp")?.status).toMatchObject({
      strategy: "discovery-refresh",
      syncable: false,
      enabled: true,
    });

    expect(bindings.get("codex-disabled")?.status).toMatchObject({
      disabledInPaseo: true,
      enabled: false,
    });
  });

  it("detects staticOverrideMasking when a discovery-refresh provider still has non-empty static models in Paseo config", () => {
    const bindings = registry.resolveProviders({
      home: "/home/tester",
      platform: "linux",
      env: { PASEO_HOME: "/var/paseo" },
      preferences: modelSyncSettings.schema.parse({}),
      availableProviders: [
        { provider: "antigravity", available: true },
        { provider: "copilot", available: true },
        { provider: "claude", available: true },
      ],
      configProviders: {
        antigravity: {
          models: [
            { id: "m1", label: "M1" },
            { id: "m2", label: "M2" },
          ],
          additionalModels: [{ id: "m3", label: "M3" }],
        },
        copilot: {
          models: [],
        },
        claude: {
          models: [{ id: "c1", label: "C1" }],
        },
      },
    });

    expect(bindings.get("antigravity")?.status).toMatchObject({
      strategy: "discovery-refresh",
      staticOverrideMasking: true,
      staticOverrideModelsCount: 2,
      staticOverrideAdditionalCount: 1,
      watchPaths: [
        "/home/tester/.gemini/antigravity-cli/magpie-settings.json",
        "/var/paseo/plugin-data/agy-magpie/adapter.json",
      ],
    });

    // Explicit empty models array does NOT mask dynamic discovery.
    expect(bindings.get("copilot")?.status).toMatchObject({
      strategy: "discovery-refresh",
      staticOverrideMasking: false,
      staticOverrideModelsCount: 0,
    });

    // file-sync providers intentionally write static models -> never flagged as masking.
    expect(bindings.get("claude")?.status).toMatchObject({
      strategy: "file-sync",
      staticOverrideMasking: false,
      staticOverrideModelsCount: 1,
    });
  });

  it("supports switching antigravity back to file-sync (using antigravity-magpie fallback) and switching any agent to inspect-only", async () => {
    const prefs = modelSyncSettings.schema.parse({
      providers: {
        antigravity: { strategy: "file-sync", enabled: true },
        copilot: { strategy: "inspect-only" },
      },
    });

    const bindings = registry.resolveProviders({
      home: "/home/tester",
      platform: "linux",
      env: {},
      preferences: prefs,
      availableProviders: [
        { provider: "antigravity", available: true },
        { provider: "copilot", available: true },
      ],
      configProviders: {},
    });

    const agy = bindings.get("antigravity");
    expect(agy?.status).toMatchObject({
      strategy: "file-sync",
      defaultStrategy: "discovery-refresh",
      strategyOrigin: "override",
      syncable: true,
      sourceFormat: "antigravity-magpie",
      sourceFormatOrigin: "auto",
      sourceOrigin: "default",
      enabled: true,
    });
    expect(await agy?.paths()).toEqual([
      "/home/tester/.gemini/antigravity-cli/magpie-settings.json",
    ]);

    const copilot = bindings.get("copilot");
    expect(copilot?.status).toMatchObject({
      strategy: "inspect-only",
      defaultStrategy: "discovery-refresh",
      strategyOrigin: "override",
      syncable: false,
      enabled: false,
      watchPaths: [],
    });
  });

  it("validates custom discovery watchPaths (expands ~ and fails closed on relative paths) and honors explicit empty watchPaths", () => {
    const prefs = modelSyncSettings.schema.parse({
      providers: {
        copilot: {
          strategy: "discovery-refresh",
          watchPaths: ["~/copilot-models.json", "/etc/copilot.json"],
        },
        antigravity: {
          strategy: "discovery-refresh",
          watchPaths: [],
        },
        "bad-acp": {
          strategy: "discovery-refresh",
          watchPaths: ["relative/file.json"],
        },
      },
    });

    const bindings = registry.resolveProviders({
      home: "/home/tester",
      platform: "linux",
      env: {},
      preferences: prefs,
      availableProviders: [
        { provider: "copilot", available: true },
        { provider: "antigravity", available: true },
      ],
      configProviders: {
        "bad-acp": { extends: "acp" },
      },
    });

    expect(bindings.get("copilot")?.status).toMatchObject({
      watchPaths: ["/home/tester/copilot-models.json", "/etc/copilot.json"],
      watchPathsOrigin: "override",
    });
    expect(bindings.get("copilot")?.status.watchDiagnostic).toBeUndefined();

    expect(bindings.get("antigravity")?.status).toMatchObject({
      watchPaths: [],
      watchPathsOrigin: "override",
    });

    expect(bindings.get("bad-acp")?.status).toMatchObject({
      watchPaths: [],
      watchPathsOrigin: "override",
      watchDiagnostic: {
        code: "watch_path_not_absolute",
        params: { path: "relative/file.json" },
      },
    });
  });

  it("allows binding a discovery-refresh agent (copilot) to file-sync via explicit sourceFormat + sourcePath override", async () => {
    const prefs = modelSyncSettings.schema.parse({
      providers: {
        copilot: {
          enabled: true,
          sourceFormat: "paseo-models-json",
          sourcePath: "/home/tester/copilot-models.json",
        },
      },
    });

    const bindings = registry.resolveProviders({
      home: "/home/tester",
      platform: "linux",
      env: {},
      preferences: prefs,
      availableProviders: [{ provider: "copilot", available: true }],
      configProviders: {},
    });

    const copilot = bindings.get("copilot");
    expect(copilot?.status).toMatchObject({
      strategy: "file-sync",
      defaultStrategy: "discovery-refresh",
      strategyOrigin: "override",
      syncable: true,
      sourceFormat: "paseo-models-json",
      sourceFormatOrigin: "override",
      sourceOrigin: "override",
      enabled: true,
    });
    expect(await copilot?.paths()).toEqual(["/home/tester/copilot-models.json"]);
  });

  it("preserves incompatible sourcePath when switching format and surfaces a clear diagnostic", async () => {
    const prefs = modelSyncSettings.schema.parse({
      providers: {
        codex: {
          sourceFormat: "claude-settings",
          sourcePath: "/home/tester/.codex/config.toml",
        },
      },
    });

    const bindings = registry.resolveProviders({
      home: "/home/tester",
      platform: "linux",
      env: {},
      preferences: prefs,
      availableProviders: [{ provider: "codex", available: true }],
      configProviders: {},
    });

    const codex = bindings.get("codex");
    expect(codex?.status).toMatchObject({
      strategy: "file-sync",
      sourceFormat: "claude-settings",
      sourceFormatOrigin: "override",
      sourceOrigin: "unresolved",
      sourceDiagnostic: {
        code: "source_path_invalid_format",
      },
    });
    expect(await codex?.read()).toMatchObject({
      ok: false,
      error: { code: "source_path_invalid_format" },
    });
  });

  it("inherits launch env through extends chains and fails closed on ambiguous CLI flags", async () => {
    const bindings = registry.resolveProviders({
      home: "/home/tester",
      platform: "linux",
      env: {},
      preferences: modelSyncSettings.schema.parse({}),
      availableProviders: [],
      configProviders: {
        "claude-base": {
          extends: "claude",
          env: { CLAUDE_CONFIG_DIR: "~/work-claude" },
        },
        "claude-child": {
          extends: "claude-base",
        },
        "claude-flagged": {
          extends: "claude",
          command: ["claude", "--settings", "/tmp/other.json"],
        },
        "codex-profile": {
          extends: "codex",
          command: ["codex", "--profile", "work"],
        },
      },
    });

    expect(await bindings.get("claude-child")?.paths()).toEqual([
      "/home/tester/work-claude/settings.json",
    ]);
    expect(bindings.get("claude-flagged")?.status).toMatchObject({
      sourceOrigin: "unresolved",
      sourceDiagnostic: { code: "source_args_override" },
    });
    expect(bindings.get("codex-profile")?.status).toMatchObject({
      sourceOrigin: "unresolved",
      sourceDiagnostic: { code: "source_args_override" },
    });
  });

  it("allows opting in an unavailable built-in agent and treats empty env vars as unset for wrapper guards", async () => {
    const bindings = registry.resolveProviders({
      home: "/home/tester",
      platform: "linux",
      env: { CLAUDE_CONFIG_DIR: "/daemon/claude" },
      preferences: modelSyncSettings.schema.parse({
        providers: { pi: { enabled: true } },
      }),
      availableProviders: [{ provider: "pi", available: false }],
      configProviders: {
        "claude-wrapper-empty-env": {
          extends: "claude",
          command: ["/opt/claude-wrapper.sh"],
          env: { CLAUDE_CONFIG_DIR: "" },
        },
        "claude-empty-env-inherits-daemon": {
          extends: "claude",
          env: { CLAUDE_CONFIG_DIR: "   " },
        },
      },
    });

    expect(bindings.get("pi")?.status).toMatchObject({
      availableInPaseo: false,
      defaultEnabled: false,
      enabled: true,
    });
    expect(bindings.get("claude-wrapper-empty-env")?.status).toMatchObject({
      sourceOrigin: "unresolved",
      sourceDiagnostic: { code: "source_custom_command", params: { variable: "CLAUDE_CONFIG_DIR" } },
    });
    expect(bindings.get("claude-empty-env-inherits-daemon")?.status.sourceOrigin).toBe("daemon");
    expect(await bindings.get("claude-empty-env-inherits-daemon")?.paths()).toEqual([
      "/daemon/claude/settings.json",
    ]);
  });
});

it("offers manual refresh for owned Direct providers without starting a discovery watcher", () => {
  const bindings = createSourceRegistry().resolveProviders({
    preferences: modelSyncSettings.schema.parse({ autoRefreshEnabled: true }),
    configProviders: {
      "codex-direct": {
        extends: "codex", enabled: false,
        description: "Managed by the Codex Direct plugin",
        command: ["C:\\Tools\\codex.exe", "-c", 'model_provider="OpenAI"'],
        models: [{ id: "existing", label: "Existing" }],
      },
    },
  });
  expect(bindings.get("codex-direct")?.status).toMatchObject({
    managedByCodexDirect: true, strategy: "inspect-only", refreshable: true,
    staticOverrideMasking: false, watchPaths: [],
  });
});
