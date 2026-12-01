import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { describe, expect, it } from "vitest";
import { buildInvalidStatus, buildStatus, PLUGIN_VERSION } from "../server/runtime";
import { statusRpc } from "../shared/rpc";
import { modelSyncSettings, SYNC_PROVIDERS } from "../shared/settings";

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
});

describe("status rpc", () => {
  it("keeps PLUGIN_VERSION aligned with package.json", () => {
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as {
      version: string;
    };
    expect(PLUGIN_VERSION).toBe(pkg.version);
  });

  it("returns a payload that satisfies its own output contract", () => {
    const status = buildStatus(modelSyncSettings.schema.parse({ codex: false, antigravity: false }));
    expect(statusRpc.output.parse(status)).toEqual({
      version: PLUGIN_VERSION,
      dryRun: true,
      autoSync: false,
      providers: [
        { provider: "claude", enabled: true, target: "models" },
        { provider: "codex", enabled: false, target: "models" },
        { provider: "antigravity", enabled: false, target: "models" },
      ],
    });
  });

  it("builds a safe invalid-settings status payload", () => {
    const status = buildInvalidStatus("同步设置无效");
    expect(statusRpc.output.parse(status)).toEqual({
      version: PLUGIN_VERSION,
      dryRun: true,
      autoSync: false,
      settingsError: "同步设置无效",
      providers: [
        { provider: "claude", enabled: false, target: "models" },
        { provider: "codex", enabled: false, target: "models" },
        { provider: "antigravity", enabled: false, target: "models" },
      ],
    });
  });
});
