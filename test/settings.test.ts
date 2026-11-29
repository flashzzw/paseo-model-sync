import { describe, expect, it } from "vitest";
import { statusRpc } from "../shared/rpc";
import { enabledProviders, modelSyncSettings } from "../shared/settings";
import { buildStatus } from "../server/status";

describe("model-sync settings", () => {
  it("defaults to both providers, dry run on, auto sync off", () => {
    const values = modelSyncSettings.schema.parse({});
    expect(values).toEqual({ claude: true, codex: true, dryRun: true, autoSync: false });
    expect(enabledProviders(values)).toEqual(["claude", "codex"]);
  });

  it("drops a provider the user switched off", () => {
    const values = modelSyncSettings.schema.parse({ claude: false });
    expect(enabledProviders(values)).toEqual(["codex"]);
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
        { provider: "claude", enabled: true },
        { provider: "codex", enabled: false },
      ],
    });
  });
});
