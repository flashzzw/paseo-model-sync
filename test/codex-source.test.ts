import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { describe, expect, it } from "vitest";
import { effortLabel, PaseoModelSchema } from "../shared/model";
import { parseCodexModels, parseCodexTopLevelModel, readCodexSource } from "../server/sources/codex";

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));
const cache: unknown = JSON.parse(readFileSync(join(fixtures, "codex/.codex/models_cache.json"), "utf8"));

describe("parseCodexTopLevelModel", () => {
  it("reads the top-level model, ignoring comment lines and inline comments", () => {
    expect(parseCodexTopLevelModel(`
# model = "comment"
  # [not-a-table]
model_provider = "example"
  model = "codex-example" # default model
[profiles.example]
model = "profile-model"
`)).toBe("codex-example");
  });

  it.each(["[profiles.example]", "  [[profiles]] # array table"])(
    "does not read a model after the first table: %s",
    (table) => {
      expect(parseCodexTopLevelModel(`${table}\nmodel = "profile-model"`)).toBeUndefined();
    },
  );

  it("supports CRLF, literal strings, and a hash inside a quoted value", () => {
    expect(parseCodexTopLevelModel("# fixture\r\nmodel = 'codex#example'\r\n")).toBe("codex#example");
    expect(parseCodexTopLevelModel('model = "codex#example" # comment')).toBe("codex#example");
  });

  it("decodes escaped basic-string characters", () => {
    expect(parseCodexTopLevelModel(String.raw`model = "codex\u002dexample"`)).toBe("codex-example");
  });

  it.each(['"""', "'''"])("ignores fake models and tables inside %s multiline strings", (delimiter) => {
    expect(parseCodexTopLevelModel([
      `developer_instructions = ${delimiter}`,
      'model = "fake"',
      "[fake.table]",
      delimiter,
      'model = "real"',
    ].join("\n"))).toBe("real");
  });

  it.each(['"""', "'''"])("continues after a %s multiline string opens and closes on one line", (delimiter) => {
    expect(parseCodexTopLevelModel(`x = ${delimiter}abc${delimiter}\nmodel = "real"`)).toBe("real");
  });

  it.each(['"""', "'''"])("ignores a table-looking line before any model in %s multiline strings", (delimiter) => {
    expect(parseCodexTopLevelModel([
      `developer_instructions = ${delimiter}`,
      "[fake.table]",
      delimiter,
      'model = "real"',
    ].join("\n"))).toBe("real");
  });

  it("does not close a multiline basic string at an escaped triple quote", () => {
    expect(parseCodexTopLevelModel(String.raw`developer_instructions = """
escaped \"""
model = "fake"
[fake.table]
"""
model = "real"`)).toBe("real");
  });

  it("allows a closing triple quote after an escaped backslash", () => {
    expect(parseCodexTopLevelModel(String.raw`developer_instructions = """
ends with a backslash \\"""
model = "real"`)).toBe("real");
  });

  it("ignores multiline delimiters inside comments and single-line strings", () => {
    expect(parseCodexTopLevelModel([
      '# """ is only a comment',
      `x = '"""'`,
      `y = "'''" # ''' is another comment`,
      'model = "real"',
    ].join("\n"))).toBe("real");
  });

  it("still stops at a real table after a multiline string", () => {
    expect(parseCodexTopLevelModel([
      'developer_instructions = """',
      "[fake.table]",
      '"""',
      "[profiles.real]",
      'model = "profile-model"',
    ].join("\n"))).toBeUndefined();
  });

  it.each(['"""', "'''"])("does not select a model inside an unclosed %s multiline string", (delimiter) => {
    expect(parseCodexTopLevelModel(`developer_instructions = ${delimiter}\nmodel = "fake"`)).toBeUndefined();
  });

  it.each(["", '# model = "comment"', "model = 123", 'model = "unterminated', String.raw`model = "bad\q"`])(
    "returns undefined when no supported model string exists: %s",
    (toml) => {
      expect(parseCodexTopLevelModel(toml)).toBeUndefined();
    },
  );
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

  it.each([
    null,
    {},
    { models: "invalid" },
    { models: [{}] },
    { models: [{ slug: 123 }] },
    { models: [{ slug: "" }] },
    { models: [{ slug: "example", supported_reasoning_levels: [{ effort: 123 }] }] },
  ])("rejects malformed cache data with a clear error: %j", (value) => {
    expect(() => parseCodexModels(value)).toThrow(/Invalid Codex models cache:/);
  });

  it("identifies the path of an invalid field", () => {
    expect(() => parseCodexModels({ models: [{}] })).toThrow(/models\.0\.slug/);
  });
});

describe("readCodexSource", () => {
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
    ["codex-missing", "ENOENT"],
    ["codex-invalid-json", "无效 JSON"],
    ["codex-invalid-shape", "models.0.slug"],
  ])("reports the cache filename on failure: %s", async (fixture, reason) => {
    const home = join(fixtures, fixture);
    const result = await readCodexSource(home);
    expect(result).toEqual({ ok: false, error: expect.stringContaining(join(home, ".codex/models_cache.json")) });
    if (!result.ok) expect(result.error).toContain(reason);
  });

  it("does not quote malformed file contents in JSON errors", async () => {
    const result = await readCodexSource(join(fixtures, "codex-invalid-json"));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).not.toContain("invalid-fixture-json");
  });
});
