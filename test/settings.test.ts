import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { describe, expect, it } from "vitest";
import { PLUGIN_VERSION } from "../server/coordinator";
import {
  isProviderSyncEnabled,
  modelSyncSettings,
  providerPreferenceKey,
  providerPreferences,
} from "../shared/settings";

describe("model-sync settings (v4)", () => {
  it("defaults autoSyncMode to off with empty provider overrides", () => {
    const values = modelSyncSettings.schema.parse({});
    expect(values).toEqual({
      autoSyncMode: "off",
      providers: {},
    });
  });

  it("validates autoSyncMode and per-provider overrides", () => {
    const values = modelSyncSettings.schema.parse({
      autoSyncMode: "preview",
      providers: {
        claude: { enabled: false },
        copilot: { enabled: true, sourceFormat: "paseo-models-json", sourcePath: "/tmp/copilot.json" },
      },
    });
    expect(values.autoSyncMode).toBe("preview");
    expect(providerPreferences(values, "copilot")).toEqual({
      enabled: true,
      sourceFormat: "paseo-models-json",
      sourcePath: "/tmp/copilot.json",
    });
  });

  it("migrates v1 preferences losslessly: autoSync + dryRun -> autoSyncMode, legacy toggles -> providers.<id>", () => {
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
      providers: {
        claude: { enabled: false },
        codex: { enabled: true },
      },
    });
  });

  it("migrates v2/v3 preferences preserving autoSync+dryRun=true as preview and merging per-provider overrides", () => {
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
      providers: {
        claude: { enabled: true, sourcePath: "/custom/settings.json" },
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

  it("resolves effective enabled defaults: syncable agents default on, catalog-only default off", () => {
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

  it("produces stable providerPreferenceKey fingerprints", () => {
    const a = modelSyncSettings.schema.parse({ providers: { claude: { enabled: true } } });
    const b = modelSyncSettings.schema.parse({
      providers: { claude: { enabled: true }, codex: { sourcePath: "/a.json" } },
    });
    expect(providerPreferenceKey(a, "claude", true)).toBe(providerPreferenceKey(b, "claude", true));
    expect(providerPreferenceKey(a, "codex", true)).not.toBe(providerPreferenceKey(b, "codex", true));
  });
});

describe("plugin version", () => {
  it("keeps PLUGIN_VERSION aligned with package.json", () => {
    const pkg = JSON.parse(
      readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"),
    ) as { version: string };
    expect(PLUGIN_VERSION).toBe(pkg.version);
  });
});
