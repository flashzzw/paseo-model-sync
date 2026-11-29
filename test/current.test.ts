import { describe, expect, it } from "vitest";
import { readCurrentModels } from "../server/current";

describe("readCurrentModels", () => {
  it.each([
    {},
    { providers: {} },
    { providers: { codex: {} } },
  ])("returns undefined when the target is missing: %j", (config) => {
    expect(readCurrentModels(config, "codex", "models")).toBeUndefined();
  });

  it("returns an empty array when the configured target is empty", () => {
    const config = { providers: { codex: { models: [] } } };
    expect(readCurrentModels(config, "codex", "models")).toEqual([]);
  });

  it("returns valid models from a structurally minimal config", () => {
    const config = {
      providers: {
        codex: {
          models: [
            { id: "manual", label: "Manual" },
            { id: "detailed", label: "Detailed", description: "Fixture model" },
          ],
        },
      },
    };
    expect(readCurrentModels(config, "codex", "models")).toEqual(config.providers.codex.models);
  });

  it("reports a nested zod path without echoing field contents", () => {
    const config = {
      providers: {
        codex: {
          models: [{
            id: "secret-model-id",
            label: "Secret model label",
            thinkingOptions: [{
              id: "thinking",
              label: 12345,
            }],
          }],
        },
      },
    };

    expect(() => readCurrentModels(config, "codex", "models")).toThrow(
      'Invalid current models for provider "codex" target "models": 0.thinkingOptions.0.label:',
    );

    try {
      readCurrentModels(config, "codex", "models");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).toContain("expected string");
      expect(message).not.toContain("secret-model-id");
      expect(message).not.toContain("Secret model label");
      expect(message).not.toContain("12345");
    }
  });
});
