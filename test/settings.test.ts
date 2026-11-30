import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { describe, expect, it } from "vitest";
import { buildInvalidStatus, buildStatus, PLUGIN_VERSION } from "../server/runtime";
import { statusRpc } from "../shared/rpc";
import { enabledProviders, modelSyncSettings, targetFor } from "../shared/settings";

describe("model-sync settings", () => {
  it("defaults: both providers, Claude fills gaps, Codex replaces, dry run on, auto sync off", () => {
    const values = modelSyncSettings.schema.parse({});
    expect(values).toEqual({
      claude: true,
      codex: true,
      claudeTarget: "additionalModels",
      codexTarget: "models",
      dryRun: true,
      autoSync: false,
    });
    expect(enabledProviders(values)).toEqual(["claude", "codex"]);
  });

  it("drops a provider the user switched off", () => {
    const values = modelSyncSettings.schema.parse({ claude: false });
    expect(enabledProviders(values)).toEqual(["codex"]);
  });

  it("lets the user switch Claude to full replacement", () => {
    const values = modelSyncSettings.schema.parse({ claudeTarget: "models" });
    expect(targetFor(values, "claude")).toBe("models");
  });

  it("rejects an unknown target", () => {
    expect(() => modelSyncSettings.schema.parse({ codexTarget: "everything" })).toThrow();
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
    const status = buildStatus(modelSyncSettings.schema.parse({ codex: false }));
    expect(statusRpc.output.parse(status)).toEqual({
      version: PLUGIN_VERSION,
      dryRun: true,
      autoSync: false,
      providers: [
        { provider: "claude", enabled: true, target: "additionalModels" },
        { provider: "codex", enabled: false, target: "models" },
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
        { provider: "claude", enabled: false, target: "additionalModels" },
        { provider: "codex", enabled: false, target: "models" },
      ],
    });
  });
});
