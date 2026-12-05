import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PaseoModelSchema } from "../shared/model";
import { ModelSyncError } from "../server/errors";
import { effortLabel } from "../server/sources/io";
import {
  codexSourcePaths,
  parseCodexModels,
  readCodexSource,
} from "../server/sources/codex";

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));
const cache: unknown = JSON.parse(readFileSync(join(fixtures, "codex/.codex/models_cache.json"), "utf8"));
const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "model-sync-codex-"));
  temporaryDirectories.push(directory);
  return directory;
}

async function configDirectory(home: string, toml: string): Promise<string> {
  const directory = join(home, ".codex");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "config.toml"), toml);
  await writeFile(join(directory, "models_cache.json"), JSON.stringify(cache));
  return directory;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("effortLabel", () => {
  it.each([
    ["low", "Low"], ["medium", "Medium"], ["high", "High"], ["xhigh", "Extra High"],
    ["max", "Max"], ["ultra", "Ultra"], ["none", "None"], ["minimal", "Minimal"],
    ["future", "Future"], ["", ""],
  ])("labels %s as %s", (id, label) => {
    expect(effortLabel(id)).toBe(label);
  });
});

describe("parseCodexModels", () => {
  it("maps labels, reasoning defaults and model defaults, filters visibility, and ignores metadata", () => {
    const models = parseCodexModels(cache, "codex-example");
    expect(models).toEqual([
      {
        id: "codex-example",
        label: "Codex Example",
        description: "A hand-written model fixture.",
        isDefault: true,
        thinkingOptions: [
          { id: "low", label: "Low" },
          { id: "high", label: "High", isDefault: true },
          { id: "xhigh", label: "Extra High" },
        ],
      },
      { id: "codex-fallback", label: "codex-fallback" },
      { id: "codex-basic", label: "codex-basic" },
    ]);
    expect(models.map((model) => PaseoModelSchema.parse(model))).toEqual(models);
    expect(models[1]).not.toHaveProperty("description");
    expect(models[1]).not.toHaveProperty("isDefault");
    expect(models[1]).not.toHaveProperty("thinkingOptions");
    expect(models[2]).not.toHaveProperty("thinkingOptions");
    expect(models[0]?.thinkingOptions?.[0]).not.toHaveProperty("isDefault");
  });

  it("does not choose a default unless it is named and visible", () => {
    for (const defaultModel of [undefined, "codex-hidden", "missing"]) {
      expect(parseCodexModels(cache, defaultModel).every((model) => !("isDefault" in model))).toBe(true);
    }
  });

  it("preserves description whitespace and the source order of reasoning levels", () => {
    expect(parseCodexModels({ models: [{
      slug: "example",
      description: "  verbatim  ",
      default_reasoning_level: "missing",
      supported_reasoning_levels: [{ effort: "ultra" }, { effort: "medium" }],
    }] })).toEqual([{
      id: "example",
      label: "example",
      description: "  verbatim  ",
      thinkingOptions: [{ id: "ultra", label: "Ultra" }, { id: "medium", label: "Medium" }],
    }]);
  });

  it("treats null Rust Option fields as absent", () => {
    expect(parseCodexModels({ models: [{
      slug: "agentrouter/gpt-6.2-astra",
      display_name: null,
      description: null,
      default_reasoning_level: null,
      supported_reasoning_levels: [{ effort: "high", description: null }],
      visibility: null,
    }, {
      slug: "agentrouter/gpt-6.2-sol",
      default_reasoning_level: null,
      supported_reasoning_levels: null,
    }] })).toEqual([
      {
        id: "agentrouter/gpt-6.2-astra",
        label: "agentrouter/gpt-6.2-astra",
        thinkingOptions: [{ id: "high", label: "High" }],
      },
      { id: "agentrouter/gpt-6.2-sol", label: "agentrouter/gpt-6.2-sol" },
    ]);
  });

  it("marks a supported configured reasoning effort as the default for the default model only", () => {
    const xhighDefault = parseCodexModels(cache, "codex-example", "xhigh")[0];
    expect(xhighDefault?.thinkingOptions).toEqual([
      { id: "low", label: "Low" },
      { id: "high", label: "High" },
      { id: "xhigh", label: "Extra High", isDefault: true },
    ]);

    const unsupported = parseCodexModels(cache, "codex-example", "max")[0];
    expect(unsupported?.thinkingOptions?.[1]).toMatchObject({ id: "high", isDefault: true });

    const nonDefault = parseCodexModels(cache, "codex-basic", "high")[0];
    expect(nonDefault?.thinkingOptions?.[1]).toMatchObject({ id: "high", isDefault: true });
    expect(nonDefault).not.toHaveProperty("isDefault");
  });

  it("removes a display name prefix and leading whitespace from descriptions", () => {
    expect(parseCodexModels({ models: [{
      slug: "example",
      display_name: "Example Model",
      description: "Example Model \t A useful description  ",
    }] })).toEqual([{
      id: "example",
      label: "Example Model",
      description: "A useful description  ",
    }]);
  });

  it("removes a leading run of display name segments, as magpie writes them", () => {
    // Real cache shape: the description repeats the display name minus its last " · " segment.
    expect(parseCodexModels({ models: [
      { slug: "a", display_name: "GPT-6 Astra · Qiandao · 16Pmagpie", description: "GPT-6 Astra · Qiandao via magpie" },
      { slug: "b", display_name: "GPT-6 Astra · Anyrouter", description: "GPT-6 Astra · Anyrouter via magpie" },
      { slug: "c", display_name: "GLM-5.3 · routing group · 16Pmagpie", description: "GLM-5.3 · routing group via magpie" },
    ] }).map((model) => model.description)).toEqual(["via magpie", "via magpie", "via magpie"]);
  });

  it("only strips display name segments at a word boundary", () => {
    const [model] = parseCodexModels({ models: [{
      slug: "example", display_name: "GPT-6 · Qiandao", description: "GPT-6X is different",
    }] });
    expect(model?.description).toBe("GPT-6X is different");
  });

  it("omits descriptions that are empty after removing a display name prefix", () => {
    const [model] = parseCodexModels({ models: [{
      slug: "example",
      display_name: "Example Model",
      description: "Example Model \n  ",
    }] });
    expect(model).not.toHaveProperty("description");
  });

  it("preserves descriptions that do not start with the display name", () => {
    expect(parseCodexModels({ models: [{
      slug: "example",
      display_name: "Example Model",
      description: "Another description  ",
    }] })).toEqual([{
      id: "example",
      label: "Example Model",
      description: "Another description  ",
    }]);
  });

  it("preserves descriptions when display_name is absent", () => {
    expect(parseCodexModels({ models: [{
      slug: "example",
      description: "Example Model  description  ",
    }] })).toEqual([{
      id: "example",
      label: "example",
      description: "Example Model  description  ",
    }]);
  });

  it("accepts an empty model list", () => {
    expect(parseCodexModels({ models: [] })).toEqual([]);
  });

  it("uses model IDs when display names are empty or blank", () => {
    expect(parseCodexModels({ models: [
      { slug: "empty", display_name: "" },
      { slug: "blank", display_name: "  " },
    ] })).toEqual([
      { id: "empty", label: "empty" },
      { id: "blank", label: "blank" },
    ]);
  });

  it.each([
    null,
    {},
    { models: "invalid" },
    { models: [{}] },
    { models: [{ slug: 123 }] },
    { models: [{ slug: "" }] },
    { models: [{ slug: "example", supported_reasoning_levels: [{ effort: 123 }] }] },
  ])("rejects malformed cache data with a clear error: %j", (value) => {
    try {
      parseCodexModels(value);
      expect.fail("expected throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ModelSyncError);
      expect((error as ModelSyncError).diagnostic.code).toBe("invalid_source_schema");
    }
  });

  it("identifies the path of an invalid field", () => {
    try {
      parseCodexModels({ models: [{}] });
      expect.fail("expected throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ModelSyncError);
      expect((error as ModelSyncError).diagnostic.params?.detail).toContain("models.0.slug");
    }
  });
});

describe("codexSourcePaths", () => {
  it("resolves a relative catalog from the explicit config directory", async () => {
    const home = await temporaryDirectory();
    const directory = await temporaryDirectory();
    await writeFile(join(directory, "config.toml"), 'model_catalog_json = "catalogs/magpie.json"\n');

    expect(await codexSourcePaths(home, directory)).toEqual([
      join(directory, "config.toml"),
      join(directory, "catalogs/magpie.json"),
    ]);
  });

  it("uses CODEX_HOME when no config directory is supplied", async () => {
    const home = await temporaryDirectory();
    const directory = await temporaryDirectory();
    await writeFile(join(directory, "config.toml"), 'model_catalog_json = "magpie-models.json"\n');
    vi.stubEnv("CODEX_HOME", directory);

    expect(await codexSourcePaths(home)).toEqual([
      join(directory, "config.toml"),
      join(directory, "magpie-models.json"),
    ]);
  });

  it("expands a home-relative catalog path against the supplied home", async () => {
    const home = await temporaryDirectory();
    const directory = await configDirectory(home, 'model_catalog_json = "~/.codex/magpie.json"\n');

    expect(await codexSourcePaths(home)).toEqual([
      join(directory, "config.toml"),
      join(home, ".codex/magpie.json"),
    ]);
  });

  it("falls back to the cache when config.toml or model_catalog_json is absent", async () => {
    const missingHome = await temporaryDirectory();
    expect(await codexSourcePaths(missingHome)).toEqual([
      join(missingHome, ".codex/config.toml"),
      join(missingHome, ".codex/models_cache.json"),
    ]);

    const configuredHome = await temporaryDirectory();
    const directory = await configDirectory(configuredHome, 'model = "codex-example"\n');
    expect(await codexSourcePaths(configuredHome)).toEqual([
      join(directory, "config.toml"),
      join(directory, "models_cache.json"),
    ]);
  });

  it.each([
    "model_catalog_json = 42",
    'model_catalog_json = "unterminated',
    'model_catalog_json = ""',
  ])("watches config.toml alone when the catalog setting is invalid: %s", async (toml) => {
    const home = await temporaryDirectory();
    const directory = await configDirectory(home, `${toml}\n`);
    expect(await codexSourcePaths(home)).toEqual([join(directory, "config.toml")]);
  });

  it("ignores catalog-like text in multiline strings and tables", async () => {
    const home = await temporaryDirectory();
    const directory = await configDirectory(home, [
      'developer_instructions = """',
      'model_catalog_json = "fake.json"',
      '"""',
      'model_catalog_json = "real.json"',
      "[profiles.example]",
      'model_catalog_json = "table.json"',
    ].join("\n"));

    expect(await codexSourcePaths(home)).toEqual([
      join(directory, "config.toml"),
      join(directory, "real.json"),
    ]);
  });

  it("parses quoted keys and multiline catalog values", async () => {
    const home = await temporaryDirectory();
    const directory = await configDirectory(home, [
      '"model_catalog_json" = """catalogs/\\',
      'magpie.json"""',
    ].join("\n"));

    expect(await codexSourcePaths(home)).toEqual([
      join(directory, "config.toml"),
      join(directory, "catalogs/magpie.json"),
    ]);
  });

  it("watches only config files when TOML is malformed", async () => {
    const home = await temporaryDirectory();
    const directory = await configDirectory(home, [
      'model_catalog_json = "magpie.json"',
      "secret = [",
    ].join("\n"));

    expect(await codexSourcePaths(home)).toEqual([join(directory, "config.toml")]);
  });
});

describe("readCodexSource", () => {
  it("prefers the configured Magpie catalog over the legacy cache", async () => {
    const home = await temporaryDirectory();
    const directory = await configDirectory(home, [
      "\uFEFF# real config.toml",
      '"model" = "magpie\\u002dmodel"',
      'model_catalog_json = "catalogs/magpie.json"',
    ].join("\n"));
    const catalogPath = join(directory, "catalogs/magpie.json");
    await mkdir(join(directory, "catalogs"));
    await writeFile(catalogPath, JSON.stringify({
      models: [{ slug: "magpie-model", display_name: "Magpie Model", visibility: "list" }],
    }));

    expect(await readCodexSource(home)).toEqual({
      ok: true,
      models: [{ id: "magpie-model", label: "Magpie Model", isDefault: true }],
      sources: [catalogPath, join(directory, "config.toml")],
    });
  });

  it("uses an explicitly supplied config directory for a configured catalog", async () => {
    const home = await temporaryDirectory();
    const directory = await temporaryDirectory();
    await writeFile(join(directory, "config.toml"), 'model_catalog_json = "catalog.json"\n');
    await writeFile(join(directory, "catalog.json"), JSON.stringify({
      models: [{ slug: "custom-home" }],
    }));

    expect(await readCodexSource(home, directory)).toEqual({
      ok: true,
      models: [{ id: "custom-home", label: "custom-home" }],
      sources: [join(directory, "catalog.json"), join(directory, "config.toml")],
    });
  });

  it.each([
    ["missing", null, "file_missing", undefined],
    ["invalid JSON", "not-json", "invalid_json", undefined],
    ["invalid shape", JSON.stringify({ models: [{}] }), "invalid_source_schema", "models.0.slug"],
  ])("reports a selected catalog failure without falling back to the cache: %s", async (_name, contents, code, detail) => {
    const home = await temporaryDirectory();
    const directory = await configDirectory(home, 'model_catalog_json = "magpie.json"\n');
    const catalogPath = join(directory, "magpie.json");
    if (contents !== null) await writeFile(catalogPath, contents);

    const result = await readCodexSource(home);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe(code);
      expect(result.error.params?.path).toBe(catalogPath);
      if (detail) expect(result.error.params?.detail).toContain(detail);
      expect(JSON.stringify(result)).not.toContain(join(directory, "models_cache.json"));
    }
  });

  it("rejects a non-string model_catalog_json instead of silently using the cache", async () => {
    const home = await temporaryDirectory();
    const directory = await configDirectory(home, "model_catalog_json = 42\n");

    expect(await readCodexSource(home)).toEqual({
      ok: false,
      error: {
        code: "invalid_config_field",
        params: { path: join(directory, "config.toml"), field: "model_catalog_json", expected: "string" },
      },
    });
  });

  it.each([
    ["model", "model = 42\n", "model"],
    ["reasoning effort", "model_reasoning_effort = false\n", "model_reasoning_effort"],
  ])("rejects a non-string %s instead of using the cache", async (_name, toml, field) => {
    const home = await temporaryDirectory();
    const directory = await configDirectory(home, toml);

    expect(await readCodexSource(home)).toEqual({
      ok: false,
      error: {
        code: "invalid_config_field",
        params: { path: join(directory, "config.toml"), field, expected: "string" },
      },
    });
  });

  it("fails closed on malformed config without falling back to the cache", async () => {
    const home = await temporaryDirectory();
    const directory = await configDirectory(home, "secret = [\n");

    const result = await readCodexSource(home);
    expect(result).toEqual({
      ok: false,
      error: { code: "invalid_toml", params: { path: join(directory, "config.toml") } },
    });
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("ignores the magpie.config.toml layer used only by an explicit CLI profile", async () => {
    const home = await temporaryDirectory();
    const directory = await configDirectory(home, 'model = "codex-example"\n');
    await writeFile(join(directory, "magpie.config.toml"), [
      'model = "codex-basic"',
      'model_catalog_json = "profile-only.json"',
    ].join("\n"));

    expect(await readCodexSource(home)).toEqual({
      ok: true,
      models: parseCodexModels(cache, "codex-example"),
      sources: [join(directory, "models_cache.json"), join(directory, "config.toml")],
    });
  });

  it("applies a configured reasoning effort to the default model", async () => {
    const home = await temporaryDirectory();
    const directory = await configDirectory(home, [
      'model = "codex-example"',
      'model_reasoning_effort = "xhigh"',
    ].join("\n"));
    expect(await readCodexSource(home)).toEqual({
      ok: true,
      models: parseCodexModels(cache, "codex-example", "xhigh"),
      sources: [join(directory, "models_cache.json"), join(directory, "config.toml")],
    });
  });

  it("reads only the hand-written cache and optional config in the supplied home", async () => {
    const home = join(fixtures, "codex");
    expect(await readCodexSource(home)).toEqual({
      ok: true,
      models: parseCodexModels(cache, "codex-example"),
      sources: [join(home, ".codex/models_cache.json"), join(home, ".codex/config.toml")],
    });
  });

  it("accepts a missing config.toml and does not invent a default", async () => {
    const home = join(fixtures, "codex-cache-only");
    expect(await readCodexSource(home)).toEqual({
      ok: true,
      models: [{ id: "codex-example", label: "codex-example" }],
      sources: [join(home, ".codex/models_cache.json")],
    });
  });

  it.each([
    ["codex-missing", "file_missing", undefined],
    ["codex-invalid-json", "invalid_json", undefined],
    ["codex-invalid-shape", "invalid_source_schema", "models.0.slug"],
  ])("reports the cache filename on failure: %s", async (fixture, code, detail) => {
    const home = join(fixtures, fixture);
    const result = await readCodexSource(home);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe(code);
      expect(result.error.params?.path).toBe(join(home, ".codex/models_cache.json"));
      if (detail) expect(result.error.params?.detail).toContain(detail);
    }
  });

  it("does not quote malformed file contents in JSON errors", async () => {
    const result = await readCodexSource(join(fixtures, "codex-invalid-json"));
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("invalid-fixture-json");
  });
});
