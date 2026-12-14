import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { describe, expect, it } from "vitest";
import { PLUGIN_VERSION } from "../server/coordinator";
import {
  DEFAULT_REFRESH_INTERVAL_SEC,
  effectiveRefreshIntervalSec,
  isProviderSyncEnabled,
  modelSyncSettings,
  providerPreferenceKey,
  providerPreferences,
} from "../shared/settings";

describe("model-sync settings (v7)", () => {
  it("defaults autoSyncMode to off, autoRefreshEnabled to false, and defaultRefreshIntervalSec to 300", () => {
    const values = modelSyncSettings.schema.parse({});
    expect(values).toEqual({
      autoSyncMode: "off",
      autoRefreshEnabled: false,
      defaultRefreshIntervalSec: DEFAULT_REFRESH_INTERVAL_SEC,
      providers: {},
    });
  });

  it("validates dual-strategy global and per-provider overrides including refreshIntervalSec bounds", () => {
    const values = modelSyncSettings.schema.parse({
      autoSyncMode: "preview",
      autoRefreshEnabled: true,
      defaultRefreshIntervalSec: 900,
      providers: {
        claude: { enabled: false },
        copilot: {
          enabled: true,
          strategy: "file-sync",
          sourceFormat: "paseo-models-json",
          sourcePath: "/tmp/copilot.json",
        },
        antigravity: {
          enabled: true,
          strategy: "discovery-refresh",
          refreshIntervalSec: 0,
          watchPaths: ["~/.gemini/antigravity-cli/magpie-settings.json"],
        },
        "custom-acp": {
          strategy: "inspect-only",
        },
      },
    });

    expect(values.autoSyncMode).toBe("preview");
    expect(values.autoRefreshEnabled).toBe(true);
    expect(values.defaultRefreshIntervalSec).toBe(900);
    expect(effectiveRefreshIntervalSec(values, "antigravity")).toBe(0);
    expect(effectiveRefreshIntervalSec(values, "copilot")).toBe(900);
    expect(providerPreferences(values, "copilot")).toEqual({
      enabled: true,
      strategy: "file-sync",
      sourceFormat: "paseo-models-json",
      sourcePath: "/tmp/copilot.json",
    });

    // Invalid interval values (1..59, >86400, negative, float) must be rejected.
    expect(() =>
      modelSyncSettings.schema.parse({ defaultRefreshIntervalSec: 30 }),
    ).toThrow();
    expect(() =>
      modelSyncSettings.schema.parse({ defaultRefreshIntervalSec: 90_000 }),
    ).toThrow();
    expect(() =>
      modelSyncSettings.schema.parse({ defaultRefreshIntervalSec: -1 }),
    ).toThrow();
    expect(() =>
      modelSyncSettings.schema.parse({ providers: { antigravity: { refreshIntervalSec: 45.5 } } }),
    ).toThrow();
  });

  it("migrates v1 preferences losslessly to v5", () => {
    const migrated = modelSyncSettings.schema.parse(
      modelSyncSettings.migrate?.(
        {
          claude: false,
          codex: true,
          claudeTarget: "additionalModels",
          codexTarget: "models",
          dryRun: false,
          autoSync: true,
        },
        1,
      ),
    );
    expect(migrated).toEqual({
      autoSyncMode: "apply",
      autoRefreshEnabled: false,
      defaultRefreshIntervalSec: 300,
      providers: {
        claude: { enabled: false },
        codex: { enabled: true },
      },
    });
  });

  it("migrates v3 preferences preserving preview mode, legacy toggles, and explicit overrides as file-sync", () => {
    const migratedPreview = modelSyncSettings.schema.parse(
      modelSyncSettings.migrate?.(
        {
          claude: false,
          codex: true,
          antigravity: false,
          dryRun: true,
          autoSync: true,
          providers: {
            claude: { enabled: true, sourcePath: "/custom/settings.json" },
            "claude-work": { enabled: false },
          },
        },
        3,
      ),
    );
    expect(migratedPreview).toEqual({
      autoSyncMode: "preview",
      autoRefreshEnabled: false,
      defaultRefreshIntervalSec: 300,
      providers: {
        claude: { enabled: true, strategy: "file-sync", sourcePath: "/custom/settings.json" },
        codex: { enabled: true },
        antigravity: { enabled: false },
        "claude-work": { enabled: false },
      },
    });

    const migratedOff = modelSyncSettings.schema.parse(
      modelSyncSettings.migrate?.({ autoSync: false, dryRun: false }, 3),
    );
    expect(migratedOff.autoSyncMode).toBe("off");
  });

  it("migrates v4 preferences to v5: explicit sourceFormat/sourcePath keeps file-sync, while unoverridden antigravity stays unset so it defaults to discovery-refresh", () => {
    const migrated = modelSyncSettings.schema.parse(
      modelSyncSettings.migrate?.(
        {
          autoSyncMode: "apply",
          providers: {
            antigravity: { enabled: true },
            "antigravity-custom": {
              enabled: true,
              sourceFormat: "antigravity-magpie",
              sourcePath: "/custom/magpie-settings.json",
            },
            copilot: {
              enabled: true,
              sourceFormat: "paseo-models-json",
              sourcePath: "/tmp/copilot.json",
            },
          },
        },
        4,
      ),
    );

    expect(migrated).toEqual({
      autoSyncMode: "apply",
      autoRefreshEnabled: false,
      defaultRefreshIntervalSec: 300,
      providers: {
        antigravity: { enabled: true },
        "antigravity-custom": {
          enabled: true,
          strategy: "file-sync",
          sourceFormat: "antigravity-magpie",
          sourcePath: "/custom/magpie-settings.json",
        },
        copilot: {
          enabled: true,
          strategy: "file-sync",
          sourceFormat: "paseo-models-json",
          sourcePath: "/tmp/copilot.json",
        },
      },
    });
  });

  it("resolves effective enabled defaults per provider", () => {
    const values = modelSyncSettings.schema.parse({
      providers: {
        claude: { enabled: false },
        copilot: { enabled: true },
      },
    });
    expect(isProviderSyncEnabled(values, "claude", true)).toBe(false);
    expect(isProviderSyncEnabled(values, "codex", true)).toBe(true);
    expect(isProviderSyncEnabled(values, "opencode", true)).toBe(true);
    expect(isProviderSyncEnabled(values, "acp-custom", false)).toBe(false);
    expect(isProviderSyncEnabled(values, "copilot", false)).toBe(true);
  });

  it("produces strategy-isolated providerPreferenceKey fingerprints so toggling one track does not churn the other", () => {
    const base = modelSyncSettings.schema.parse({
      autoSyncMode: "preview",
      autoRefreshEnabled: false,
      defaultRefreshIntervalSec: 300,
      providers: { claude: { enabled: true } },
    });
    const refreshToggled = modelSyncSettings.schema.parse({
      ...base,
      autoRefreshEnabled: true,
      defaultRefreshIntervalSec: 600,
    });
    const syncToggled = modelSyncSettings.schema.parse({
      ...base,
      autoSyncMode: "apply",
    });

    // Toggling autoRefreshEnabled/defaultRefreshIntervalSec must NOT change file-sync keys.
    expect(providerPreferenceKey(base, "claude", true, "file-sync")).toBe(
      providerPreferenceKey(refreshToggled, "claude", true, "file-sync"),
    );
    // Toggling autoSyncMode must NOT change discovery-refresh keys.
    expect(providerPreferenceKey(base, "antigravity", true, "discovery-refresh")).toBe(
      providerPreferenceKey(syncToggled, "antigravity", true, "discovery-refresh"),
    );
    // Changing relevant track settings DOES change the key.
    expect(providerPreferenceKey(base, "antigravity", true, "discovery-refresh")).not.toBe(
      providerPreferenceKey(refreshToggled, "antigravity", true, "discovery-refresh"),
    );
  });

  it("validates and migrates v6 preferences (sorting, thinking defaults, defaultModeId) and isolates preference keys", () => {
    const migrated = modelSyncSettings.schema.parse(
      modelSyncSettings.migrate?.(
        {
          autoSyncMode: "apply",
          autoRefreshEnabled: true,
          defaultRefreshIntervalSec: 600,
          providers: {
            claude: {
              enabled: true,
              modelSortMode: "custom",
              modelOrder: ["m2", "m1", "m2", "  "],
              modelThinkingDefaults: { m1: "high", "": "low", m2: "  " },
              defaultModeId: "plan",
            },
          },
        },
        5,
      ),
    );

    expect(migrated.providers.claude).toEqual({
      enabled: true,
      modelSortMode: "custom",
      modelOrder: ["m2", "m1"],
      modelThinkingDefaults: { m1: "high" },
      defaultModeId: "plan",
    });

    const withModeChanged = modelSyncSettings.schema.parse({
      ...migrated,
      providers: {
        claude: { ...migrated.providers.claude, defaultModeId: "bypassPermissions" },
      },
    });
    const withOrderChanged = modelSyncSettings.schema.parse({
      ...migrated,
      providers: {
        claude: { ...migrated.providers.claude, modelOrder: ["m1", "m2"] },
      },
    });
    const withThinkingChanged = modelSyncSettings.schema.parse({
      ...migrated,
      providers: {
        claude: { ...migrated.providers.claude, modelThinkingDefaults: { m1: "max" } },
      },
    });

    // defaultModeId never affects file-sync or discovery-refresh watcher keys.
    expect(providerPreferenceKey(migrated, "claude", true, "file-sync")).toBe(
      providerPreferenceKey(withModeChanged, "claude", true, "file-sync"),
    );
    expect(providerPreferenceKey(migrated, "claude", true, "discovery-refresh")).toBe(
      providerPreferenceKey(withModeChanged, "claude", true, "discovery-refresh"),
    );
    // modelOrder and modelThinkingDefaults DO affect file-sync keys.
    expect(providerPreferenceKey(migrated, "claude", true, "file-sync")).not.toBe(
      providerPreferenceKey(withOrderChanged, "claude", true, "file-sync"),
    );
    expect(providerPreferenceKey(migrated, "claude", true, "file-sync")).not.toBe(
      providerPreferenceKey(withThinkingChanged, "claude", true, "file-sync"),
    );
    // modelThinkingDefaults does NOT affect discovery-refresh keys (runtime only).
    expect(providerPreferenceKey(migrated, "claude", true, "discovery-refresh")).toBe(
      providerPreferenceKey(withThinkingChanged, "claude", true, "discovery-refresh"),
    );
  });

  it("sanitizes blank defaultModeId and malformed modelOrder/modelThinkingDefaults during migration", () => {
    const migrated = modelSyncSettings.schema.parse(
      modelSyncSettings.migrate?.(
        {
          providers: {
            claude: {
              enabled: true,
              defaultModeId: "   ",
              modelOrder: "not-an-array",
              modelThinkingDefaults: null,
            },
            codex: {
              defaultModeId: "  plan  ",
              modelOrder: [],
              modelThinkingDefaults: ["not-a-record"],
            },
          },
        },
        5,
      ),
    );

    expect(migrated.providers.claude).toEqual({ enabled: true });
    expect(migrated.providers.codex).toEqual({ defaultModeId: "plan" });
  });

  it("validates and migrates v7 customModels & excludedModels with mutual exclusivity and file-sync preference key sensitivity", () => {
    const migrated = modelSyncSettings.schema.parse(
      modelSyncSettings.migrate?.(
        {
          providers: {
            "codex-direct": {
              customModels: [
                { id: "gpt-6.3-astra", label: "Older Entry" },
                {
                  id: "gpt-6.3-astra",
                  label: "GPT-6.3 Astra",
                  thinkingOptions: [
                    { id: "low", label: "Low" },
                    { id: "medium", label: "Medium", isDefault: true },
                  ],
                },
                { id: "   ", label: "Blank Ignored" },
              ],
              excludedModels: [
                "legacy-model",
                { id: "gpt-6.3-astra", label: "Overridden by custom" },
                { id: "old-mini", label: "Old Mini" },
              ],
            },
          },
        },
        6,
      ),
    );

    expect(migrated.providers["codex-direct"]).toEqual({
      customModels: [
        {
          id: "gpt-6.3-astra",
          label: "GPT-6.3 Astra",
          thinkingOptions: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium", isDefault: true },
          ],
        },
      ],
      excludedModels: [
        { id: "legacy-model", label: "legacy-model" },
        { id: "old-mini", label: "Old Mini" },
      ],
    });

    const withoutCustom = modelSyncSettings.schema.parse({
      providers: {
        "codex-direct": {
          excludedModels: migrated.providers["codex-direct"]?.excludedModels,
        },
      },
    });
    expect(providerPreferenceKey(migrated, "codex-direct", true, "file-sync")).not.toBe(
      providerPreferenceKey(withoutCustom, "codex-direct", true, "file-sync"),
    );
    expect(providerPreferenceKey(migrated, "codex-direct", true, "discovery-refresh")).toBe(
      providerPreferenceKey(withoutCustom, "codex-direct", true, "discovery-refresh"),
    );
  });
});

describe("plugin version", () => {
  it("keeps PLUGIN_VERSION aligned with package.json", () => {
    const pkg = JSON.parse(
      readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"),
    ) as { version: string };
    expect(PLUGIN_VERSION).toBe(pkg.version);
    expect(PLUGIN_VERSION).toBe("0.7.0");
  });
});
