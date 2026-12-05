import { describe, expect, it } from "vitest";
import { modelSyncSettings } from "../shared/settings";
import { createSourceRegistry } from "../server/sources/registry";

describe("SourceRegistry", () => {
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

  it("includes every available or configured Paseo provider, binds built-ins/extends/antigravity, and keeps copilot & unbound ACP catalog-only", () => {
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
      "antigravity",
      "codex-disabled",
      "my-acp",
    ]);

    expect(bindings.get("claude-work")?.status).toMatchObject({
      provider: "claude-work",
      baseProvider: "claude",
      label: "Claude Work",
      syncable: true,
      sourceFormat: "claude-settings",
      sourceFormatOrigin: "auto",
      enabled: true,
      disabledInPaseo: false,
    });

    expect(bindings.get("opencode")?.status).toMatchObject({
      sourceFormat: "opencode",
      syncable: true,
      enabled: true,
    });

    expect(bindings.get("pi")?.status).toMatchObject({
      sourceFormat: "pi",
      syncable: true,
      availableInPaseo: false,
      disabledInPaseo: false,
      defaultEnabled: false,
      enabled: false,
    });

    expect(bindings.get("copilot")?.status).toMatchObject({
      syncable: false,
      sourceOrigin: "none",
      enabled: false,
    });
    expect(bindings.get("copilot")?.status.sourceFormat).toBeUndefined();

    expect(bindings.get("my-acp")?.status).toMatchObject({
      syncable: false,
      sourceOrigin: "none",
      enabled: false,
    });

    expect(bindings.get("antigravity")?.status).toMatchObject({
      syncable: true,
      sourceFormat: "antigravity-magpie",
      sourceFormatOrigin: "auto",
      enabled: true,
    });

    expect(bindings.get("codex-disabled")?.status).toMatchObject({
      disabledInPaseo: true,
      enabled: false,
    });
  });

  it("allows binding a catalog-only agent (copilot) via explicit sourceFormat + sourcePath override", async () => {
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
