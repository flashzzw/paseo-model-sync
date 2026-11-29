import { describe, expect, it } from "vitest";
import { statusRpc } from "../shared/rpc";
import { enabledProviders, modelSyncSettings, targetFor } from "../shared/settings";
import { buildStatus } from "../server/status";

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
  it("returns a payload that satisfies its own output contract", () => {
    const status = buildStatus(modelSyncSettings.schema.parse({ codex: false }));
    expect(statusRpc.output.parse(status)).toEqual({
      version: "0.1.0",
      dryRun: true,
      autoSync: false,
      providers: [
        { provider: "claude", enabled: true, target: "additionalModels" },
        { provider: "codex", enabled: false, target: "models" },
      ],
    });
  });
});
