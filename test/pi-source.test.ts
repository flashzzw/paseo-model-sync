import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PaseoModelSchema } from "../shared/model";
import { parsePiModels, piSourceAdapter } from "../server/sources/pi";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "model-sync-pi-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("parsePiModels", () => {
  it("parses Pi models.json with provider prefixes, reasoning thinking levels, and settings defaults", () => {
    const models = parsePiModels(
      {
        providers: {
          anthropic: {
            apiKey: "sk-pi-secret",
            models: [
              { id: "claude-opus-4", name: "Claude Opus 4", reasoning: true },
              {
                id: "claude-custom",
                name: "Custom Thinker",
                reasoning: true,
                thinkingLevelMap: { off: null, minimal: null, medium: null, xhigh: "xhigh" },
              },
            ],
          },
          ollama: {
            models: [{ id: "qwen3-coder", name: "Qwen3 Coder" }],
          },
        },
      },
      {
        defaultProvider: "anthropic",
        defaultModel: "claude-custom",
        defaultThinkingLevel: "xhigh",
      },
    );

    expect(models).toEqual([
      {
        id: "anthropic/claude-opus-4",
        label: "Claude Opus 4",
        description: "anthropic",
        thinkingOptions: [
          { id: "off", label: "Off" },
          { id: "minimal", label: "Minimal" },
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium", isDefault: true },
          { id: "high", label: "High" },
        ],
      },
      {
        id: "anthropic/claude-custom",
        label: "Custom Thinker",
        description: "anthropic",
        isDefault: true,
        thinkingOptions: [
          { id: "low", label: "Low" },
          { id: "high", label: "High" },
          { id: "xhigh", label: "Extra High", isDefault: true },
        ],
      },
      {
        id: "ollama/qwen3-coder",
        label: "Qwen3 Coder",
        description: "ollama",
      },
    ]);
    expect(JSON.stringify(models)).not.toContain("sk-pi-secret");
    for (const model of models) expect(PaseoModelSchema.parse(model)).toEqual(model);
  });

  it("matches defaultModel with explicit provider/model format and slash-containing provider model IDs", () => {
    const models = parsePiModels(
      {
        providers: {
          openai: { models: [{ id: "gpt-5" }] },
        },
      },
      { defaultModel: "openai/gpt-5" },
    );

    expect(models).toEqual([{ id: "openai/gpt-5", label: "gpt-5", description: "openai", isDefault: true }]);

    const openRouterModels = parsePiModels(
      {
        providers: {
          openrouter: { models: [{ id: "anthropic/claude-sonnet-4", name: "Claude Sonnet 4" }] },
        },
      },
      { defaultProvider: "openrouter", defaultModel: "anthropic/claude-sonnet-4" },
    );
    expect(openRouterModels).toEqual([
      {
        id: "openrouter/anthropic/claude-sonnet-4",
        label: "Claude Sonnet 4",
        description: "openrouter",
        isDefault: true,
      },
    ]);
  });
});

describe("piSourceAdapter", () => {
  it("resolves PI_CODING_AGENT_DIR and reads models.json + optional settings.json", async () => {
    const home = await makeTempDir();
    const agentDir = join(home, "custom-pi");
    await mkdir(agentDir, { recursive: true });
    await writeFile(
      join(agentDir, "models.json"),
      `{
        // Pi JSONC models
        "providers": {
          "openai": { "models": [{ "id": "o3", "name": "o3" }] }
        }
      }`,
    );
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({ defaultProvider: "openai", defaultModel: "o3" }),
    );

    const resolved = piSourceAdapter.locate({
      chain: [],
      home,
      platform: "linux",
      env: { PI_CODING_AGENT_DIR: agentDir },
    });

    expect(resolved.origin).toBe("daemon");
    if (resolved.origin === "unresolved") expect.fail("expected resolved");
    expect(await resolved.paths()).toEqual([
      join(agentDir, "models.json"),
      join(agentDir, "settings.json"),
    ]);

    const result = await resolved.read();
    expect(result).toEqual({
      ok: true,
      models: [{ id: "openai/o3", label: "o3", description: "openai", isDefault: true }],
      sources: [join(agentDir, "models.json"), join(agentDir, "settings.json")],
    });
  });

  it("succeeds when optional settings.json is absent", async () => {
    const home = await makeTempDir();
    const agentDir = join(home, ".pi", "agent");
    await mkdir(agentDir, { recursive: true });
    await writeFile(
      join(agentDir, "models.json"),
      JSON.stringify({ providers: { local: { models: [{ id: "m1" }] } } }),
    );

    const resolved = piSourceAdapter.locate({
      chain: [],
      home,
      platform: "linux",
      env: {},
    });

    if (resolved.origin === "unresolved") expect.fail("expected resolved");
    const result = await resolved.read();
    expect(result).toEqual({
      ok: true,
      models: [{ id: "local/m1", label: "m1", description: "local" }],
      sources: [join(agentDir, "models.json")],
    });
  });

  it("fails closed for custom wrapper commands", () => {
    const resolved = piSourceAdapter.locate({
      chain: [{ command: ["/opt/wrappers/pi-wrapper"] }],
      home: "/home/tester",
      platform: "linux",
      env: {},
    });
    expect(resolved.origin).toBe("unresolved");
    if (resolved.origin !== "unresolved") expect.fail("expected unresolved");
    expect(resolved.error.code).toBe("source_custom_command");
  });
});
