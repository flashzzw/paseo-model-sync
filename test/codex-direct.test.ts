import { describe, expect, it } from "vitest";
import { isCodexDirectProfile, resolveCodexDirectCatalogSettings } from "../server/codex-direct";
import { modelSyncSettings } from "../shared/settings";

describe("Codex Direct ownership and catalog settings", () => {
  it.each([
    ["codex", "-c", 'model_provider="codex-direct"'],
    ["codex", "--profile", "codex-direct"],
    ["C:\\Program Files\\Codex\\codex.exe", "-c", 'model_provider="OpenAI"'],
  ])("recognizes owned launch configurations without depending on argv positions: %s", (...command) => {
    expect(isCodexDirectProfile("codex-direct", {
      extends: "codex", description: "Managed by the Codex Direct plugin", command,
    })).toBe(true);
  });

  it("does not adopt an unowned provider", () => {
    expect(isCodexDirectProfile("codex-direct", { extends: "codex", command: ["codex"] })).toBe(false);
    expect(isCodexDirectProfile("other", { extends: "codex", description: "Managed by the Codex Direct plugin" })).toBe(false);
  });

  it("preserves a configured review model and rejects one hidden from the effective catalog", () => {
    const models = [{ id: "default", label: "Default" }, { id: "review", label: "Review" }];
    const preferences = modelSyncSettings.schema.parse({ providers: { "codex-direct": { reviewModelId: "review" } } });
    expect(resolveCodexDirectCatalogSettings(models, preferences)).toEqual({ models, reviewModelId: "review" });
    expect(() => resolveCodexDirectCatalogSettings(models, modelSyncSettings.schema.parse({
      providers: { "codex-direct": { reviewModelId: "review", excludedModels: [models[1]] } },
    }))).toThrow("review");
    expect(resolveCodexDirectCatalogSettings(models, modelSyncSettings.schema.parse({}))).toEqual({ models });
  });
});
