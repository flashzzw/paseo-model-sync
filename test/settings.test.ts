import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { describe, expect, it } from "vitest";
import { PLUGIN_VERSION } from "../server/runtime";
import { modelSyncSettings, SYNC_PROVIDERS, syncEnabled } from "../shared/settings";

describe("model-sync settings", () => {
  it("defaults all three providers on with full replacement, dry run on, and auto sync off", () => {
    const values = modelSyncSettings.schema.parse({});
    expect(values).toEqual({
      claude: true,
      codex: true,
      antigravity: true,
      dryRun: true,
      autoSync: false,
    });
    expect(SYNC_PROVIDERS).toEqual(["claude", "codex", "antigravity"]);
  });

  it("drops a provider the user switched off", () => {
    const values = modelSyncSettings.schema.parse({ claude: false, antigravity: false });
    expect(values).toMatchObject({ claude: false, codex: true, antigravity: false });
  });

  it("migrates v1 preferences by preserving toggles and discarding obsolete targets", () => {
    const migrated = modelSyncSettings.schema.parse(modelSyncSettings.migrate?.(
      {
        claude: false,
        codex: true,
        claudeTarget: "additionalModels",
        codexTarget: "models",
        dryRun: false,
        autoSync: true,
      },
      1,
    ));
    expect(migrated).toEqual({
      claude: false,
      codex: true,
      antigravity: true,
      dryRun: false,
      autoSync: true,
    });
  });

  it("preserves v2 built-in toggles and supports independent provider preferences", () => {
    const migrated = modelSyncSettings.schema.parse(modelSyncSettings.migrate?.({ claude: false, autoSync: true }, 2));
    expect(migrated).toMatchObject({ claude: false, codex: true, autoSync: true, dryRun: true });
    const values = modelSyncSettings.schema.parse({ ...migrated, providers: { "claude-work": { enabled: false } } });
    expect(syncEnabled(values, "claude", "claude")).toBe(false);
    expect(syncEnabled(values, "claude-work", "claude")).toBe(false);
    expect(syncEnabled(values, "claude-personal", "claude")).toBe(true);
  });
});

describe("status rpc", () => {
  it("keeps PLUGIN_VERSION aligned with package.json", () => {
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as {
      version: string;
    };
    expect(PLUGIN_VERSION).toBe(pkg.version);
  });

});
