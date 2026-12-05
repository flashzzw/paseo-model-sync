import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PaseoModelSchema } from "../shared/model";
import { ModelSyncError } from "../server/errors";
import {
  opencodeSourceAdapter,
  parseOpenCodeModels,
} from "../server/sources/opencode";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "model-sync-opencode-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("parseOpenCodeModels", () => {
  it("parses v1 provider map with reasoning variants and default model", () => {
    const models = parseOpenCodeModels({
      model: "openai/gpt-5",
      provider: {
        openai: {
          apiKey: "sk-secret-do-not-expose",
          models: {
            "gpt-5": {
              name: "GPT-5",
              reasoning: true,
              variants: {
                low: { reasoningEffort: "low" },
                high: { reasoningEffort: "high" },
                xhigh: { reasoningEffort: "xhigh" },
              },
            },
            "gpt-5-mini": {
              name: "GPT-5 Mini",
              description: "Fast reasoning",
            },
          },
        },
        anthropic: {
          models: {
            "claude-opus": {
              name: "Claude Opus",
              reasoning: true,
            },
          },
        },
      },
    });

    expect(models).toEqual([
      {
        id: "openai/gpt-5",
        label: "GPT-5",
        description: "openai",
        isDefault: true,
        thinkingOptions: [
          { id: "default", label: "Default", isDefault: true },
          { id: "low", label: "Low" },
          { id: "high", label: "High" },
          { id: "xhigh", label: "Extra High" },
        ],
      },
      {
        id: "openai/gpt-5-mini",
        label: "GPT-5 Mini",
        description: "openai",
      },
      {
        id: "anthropic/claude-opus",
        label: "Claude Opus",
        description: "anthropic",
      },
    ]);
    expect(JSON.stringify(models)).not.toContain("sk-secret-do-not-expose");
    for (const model of models) expect(PaseoModelSchema.parse(model)).toEqual(model);
  });

  it("supports v2 providers key and merges without duplicating identical provider/model IDs", () => {
    const models = parseOpenCodeModels({
      model: "custom/my-model",
      providers: {
        custom: {
          models: {
            "my-model": { name: "My Custom Model" },
          },
        },
      },
    });

    expect(models).toEqual([
      { id: "custom/my-model", label: "My Custom Model", description: "custom", isDefault: true },
    ]);
  });

  it("deduplicates default variants and filters disabled array-form variants", () => {
    const models = parseOpenCodeModels({
      providers: {
        acme: {
          models: {
            m1: {
              name: "M1",
              variants: { default: {}, high: {} },
            },
            m2: {
              name: "M2",
              variants: [{ id: "low", disabled: true }, { id: "high" }],
            },
          },
        },
      },
    });

    expect(models).toEqual([
      {
        id: "acme/m1",
        label: "M1",
        description: "acme",
        thinkingOptions: [
          { id: "default", label: "Default", isDefault: true },
          { id: "high", label: "High" },
        ],
      },
      {
        id: "acme/m2",
        label: "M2",
        description: "acme",
        thinkingOptions: [
          { id: "default", label: "Default", isDefault: true },
          { id: "high", label: "High" },
        ],
      },
    ]);
  });

  it("rejects non-object top-level config with structured diagnostic", () => {
    expect(() => parseOpenCodeModels([])).toThrow(ModelSyncError);
    expect(() => parseOpenCodeModels({ model: 123 })).toThrow(ModelSyncError);
  });
});

describe("opencodeSourceAdapter", () => {
  it("reads JSONC files with comments and trailing commas via XDG_CONFIG_HOME", async () => {
    const home = await makeTempDir();
    const xdg = join(home, "xdg");
    const configDir = join(xdg, "opencode");
    await mkdir(configDir, { recursive: true });
    const configPath = join(configDir, "opencode.jsonc");
    await writeFile(
      configPath,
      `{
        // OpenCode JSONC config
        "model": "acme/alpha",
        "provider": {
          "acme": {
            "options": { "apiKey": "secret-token-xyz" },
            "models": {
              "alpha": { "name": "Alpha", }, /* trailing comma */
            },
          },
        },
      }`,
    );

    const resolved = opencodeSourceAdapter.locate({
      chain: [],
      home,
      platform: "linux",
      env: { XDG_CONFIG_HOME: xdg },
    });

    expect(resolved.origin).toBe("daemon");
    if (resolved.origin === "unresolved") expect.fail("expected resolved source");
    expect(await resolved.paths()).toEqual([configPath]);
    const result = await resolved.read();
    expect(result).toEqual({
      ok: true,
      models: [{ id: "acme/alpha", label: "Alpha", description: "acme", isDefault: true }],
      sources: [configPath],
    });
    expect(JSON.stringify(result)).not.toContain("secret-token-xyz");
  });

  it("prefers OPENCODE_CONFIG over OPENCODE_CONFIG_DIR and XDG_CONFIG_HOME", async () => {
    const home = await makeTempDir();
    const explicitPath = join(home, "custom-opencode.json");
    await writeFile(explicitPath, JSON.stringify({ provider: { a: { models: { m1: {} } } } }));

    const resolved = opencodeSourceAdapter.locate({
      chain: [],
      home,
      platform: "linux",
      env: { OPENCODE_CONFIG: explicitPath },
    });

    expect(resolved.origin).toBe("daemon");
    if (resolved.origin === "unresolved") expect.fail("expected resolved source");
    expect(await resolved.paths()).toEqual([explicitPath]);
    const result = await resolved.read();
    expect(result.ok).toBe(true);
  });

  it("fails closed when OPENCODE_CONFIG_CONTENT inline env var is set", () => {
    const resolved = opencodeSourceAdapter.locate({
      chain: [],
      home: "/home/tester",
      platform: "linux",
      env: { OPENCODE_CONFIG_CONTENT: '{"model":"inline/x"}' },
    });

    expect(resolved.origin).toBe("unresolved");
    if (resolved.origin !== "unresolved") expect.fail("expected unresolved");
    expect(resolved.error.code).toBe("source_inline_config_override");
    expect(JSON.stringify(resolved)).not.toContain("inline/x");
  });

  it("fails closed for custom wrapper commands when no override path is configured", () => {
    const resolved = opencodeSourceAdapter.locate({
      chain: [{ command: ["/usr/local/bin/my-opencode-wrapper.sh"] }],
      home: "/home/tester",
      platform: "linux",
      env: {},
    });

    expect(resolved.origin).toBe("unresolved");
    if (resolved.origin !== "unresolved") expect.fail("expected unresolved");
    expect(resolved.error.code).toBe("source_custom_command");
  });

  it("reports file_missing without leaking unrelated data", async () => {
    const home = await makeTempDir();
    const missing = join(home, "missing.jsonc");
    const resolved = opencodeSourceAdapter.locate({
      chain: [],
      overridePath: missing,
      home,
      platform: "linux",
      env: {},
    });
    if (resolved.origin === "unresolved") expect.fail("expected resolved");
    expect(await resolved.read()).toEqual({
      ok: false,
      error: { code: "file_missing", params: { path: missing } },
    });
  });
});
