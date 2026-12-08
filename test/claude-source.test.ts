import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PaseoModelSchema, PaseoThinkingOptionSchema } from "../shared/model";
import { claudeThinkingOptions, parseClaudeCapabilities, parseClaudeModels, readClaudeSettingsFile } from "../server/sources/claude";
import { ModelSyncError } from "../server/errors";

vi.mock("node:fs/promises", async (importOriginal) => {
  const filesystem = await importOriginal<typeof import("node:fs/promises")>();
  return { ...filesystem, readFile: vi.fn(filesystem.readFile) };
});

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));
const settings: unknown = JSON.parse(readFileSync(join(fixtures, "claude/settings.json"), "utf8"));
const token = "fixture-token-do-not-leak";

afterEach(() => vi.clearAllMocks());

describe("parseClaudeCapabilities", () => {
  it("matches an exact model and retains unknown capabilities", () => {
    expect(parseClaudeCapabilities("a/b=effort,future_capability", "a/b")).toEqual(new Map([
      ["effort", true], ["future_capability", true],
    ]));
  });

  it("removes every case-insensitive [1m] suffix from the model before matching", () => {
    expect(parseClaudeCapabilities("a/b=effort", "a[1M]/b[1m]")).toEqual(new Map([["effort", true]]));
    expect(parseClaudeCapabilities("a/b[1m]=effort", "a/b[1m]")).toEqual(new Map());
  });

  it.each(["a/b", "a/b-longer", "a/b[1m]"])("matches a trailing-star prefix for %s", (id) => {
    expect(parseClaudeCapabilities(" a/* = effort ", id)).toEqual(new Map([["effort", true]]));
  });

  it("allows a bare star to match all models", () => {
    expect(parseClaudeCapabilities("*=effort", "any/model")).toEqual(new Map([["effort", true]]));
  });

  it("disables capabilities and lets later entries override earlier entries", () => {
    expect(parseClaudeCapabilities(
      "a/b=effort,max_effort;a/*=-effort,-max_effort;a/b=effort,xhigh_effort,-xhigh_effort", "a/b",
    )).toEqual(new Map([["effort", true], ["max_effort", false], ["xhigh_effort", false]]));
  });

  it("applies global segments in their original order alongside scoped segments", () => {
    expect(parseClaudeCapabilities("effort,max_effort;a/b=-effort;-max_effort;a/*=effort", "a/b"))
      .toEqual(new Map([["effort", true], ["max_effort", false]]));
  });

  it("ignores nonmatching scopes and empty selectors without treating internal stars as wildcards", () => {
    expect(parseClaudeCapabilities("a=effort;A/b=effort;b*=effort;a/*/b=effort; =effort", "a/b"))
      .toEqual(new Map());
  });

  it("splits at only the first equals sign and preserves capability names after negation", () => {
    expect(parseClaudeCapabilities("a/b=custom=value,- effort", "a/b"))
      .toEqual(new Map([["custom=value", true], [" effort", false]]));
  });

  it.each([undefined, "", " ; , ; =effort; a/b=,,- "])("ignores missing or empty capabilities: %s", (value) => {
    expect(parseClaudeCapabilities(value, "a/b")).toEqual(new Map());
  });
});

describe("claudeThinkingOptions", () => {
  it("uses low, medium, high for effort alone and defaults to high", () => {
    expect(claudeThinkingOptions(new Map([["effort", true]]))).toEqual([
      { id: "low", label: "Low" },
      { id: "medium", label: "Medium" },
      { id: "high", label: "High", isDefault: true },
    ]);
  });

  it("adds xhigh then max with the shared labels", () => {
    const options = claudeThinkingOptions(new Map([
      ["effort", true], ["max_effort", true], ["xhigh_effort", true],
    ]), "xhigh");
    expect(options).toStrictEqual([
      { id: "low", label: "Low" },
      { id: "medium", label: "Medium" },
      { id: "high", label: "High" },
      { id: "xhigh", label: "Extra High", isDefault: true },
      { id: "max", label: "Max" },
    ]);
    expect(options?.map((option) => PaseoThinkingOptionSchema.parse(option))).toEqual(options);
  });

  it.each([undefined, false])("leaves options and their defaults unset when effort is %s", (effort) => {
    const capabilities = new Map([["xhigh_effort", true], ["max_effort", true]]);
    if (effort !== undefined) capabilities.set("effort", effort);
    expect(claudeThinkingOptions(capabilities, "max")).toBeUndefined();
  });

  it.each(["xhigh_effort", "max_effort"])("adds only the enabled optional level: %s", (capability) => {
    const options = claudeThinkingOptions(new Map([["effort", true], [capability, true]]));
    expect(options?.map(({ id }) => id)).toEqual(["low", "medium", "high", capability === "xhigh_effort" ? "xhigh" : "max"]);
  });

  it("does not add disabled optional levels", () => {
    expect(claudeThinkingOptions(new Map([
      ["effort", true], ["xhigh_effort", false], ["max_effort", false],
    ]))?.map(({ id }) => id)).toEqual(["low", "medium", "high"]);
  });

  it.each(["low", "medium", "high", "xhigh", "max"])("selects supported effortLevel %s as the only default", (level) => {
    const options = claudeThinkingOptions(new Map([
      ["effort", true], ["xhigh_effort", true], ["max_effort", true],
    ]), level)!;
    expect(options.filter((option) => "isDefault" in option)).toEqual([
      { id: level, label: level === "xhigh" ? "Extra High" : level.charAt(0).toUpperCase() + level.slice(1), isDefault: true },
    ]);
  });

  it.each([undefined, "", "xhigh", "max", "unknown", " low "])("falls back to high for unavailable effortLevel %s", (level) => {
    const options = claudeThinkingOptions(new Map([["effort", true]]), level)!;
    expect(options.filter((option) => "isDefault" in option)).toEqual([{ id: "high", label: "High", isDefault: true }]);
  });
});

describe("parseClaudeModels", () => {
  it("merges picker, default and env models in order, keeping the first trimmed id", () => {
    const models = parseClaudeModels(settings);
    expect(models.map(({ id, label, description, isDefault }) => ({ id, label, description, isDefault }))).toEqual([
      { id: "provider/extra", label: "Extra Model", description: "Extra Model via fixture  ", isDefault: undefined },
      { id: "provider/opus", label: "Opus Fixture", description: undefined, isDefault: true },
      { id: "provider/fast", label: "provider/fast", description: undefined, isDefault: undefined },
      { id: "provider/fable", label: "provider/fable", description: undefined, isDefault: undefined },
      { id: "provider/sonnet", label: "provider/sonnet", description: undefined, isDefault: undefined },
      { id: "provider/haiku", label: "provider/haiku", description: undefined, isDefault: undefined },
    ]);
    expect(models[0]?.thinkingOptions?.map(({ id }) => id)).toEqual(["low", "medium", "high", "xhigh"]);
    expect(models[1]?.thinkingOptions?.map(({ id }) => id)).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(models[0]?.thinkingOptions?.find(({ isDefault }) => isDefault)?.id).toBe("xhigh");
    expect(models.map((model) => PaseoModelSchema.parse(model))).toEqual(models);
    expect(JSON.stringify(models)).not.toContain(token);
    expect(JSON.stringify(models)).not.toContain("ignored-top-level-metadata");
    for (const model of models.slice(1)) expect(model).not.toHaveProperty("description");
    for (const model of models.filter(({ id }) => id !== "provider/opus")) expect(model).not.toHaveProperty("isDefault");
  });

  it("keeps the explicit default ID in the matching tier's position in a replacement picker", () => {
    const models = parseClaudeModels({
      modelPicker: { replaceBuiltInOptions: true, options: [
        { model: "sonnet", label: "Routed Sonnet" }, { model: "other" },
        { model: " sonnet ", label: "Duplicate Sonnet" },
      ] },
      model: "group/main[1m]", effortLevel: "xhigh",
      env: {
        ANTHROPIC_DEFAULT_SONNET_MODEL: "group/main[1m]",
        ANTHROPIC_SMALL_FAST_MODEL: "background-only",
        CLAUDE_CODE_MODEL_CAPABILITIES: "group/main=effort,xhigh_effort",
      },
    });
    expect(models.map(m => m.id)).toEqual(["group/main[1m]", "other"]);
    expect(models[0]).toMatchObject({ isDefault: true, label: "Routed Sonnet" });
    expect(models[0]?.thinkingOptions?.find(o => o.isDefault)?.id).toBe("xhigh");
  });

  it.each(["fable", "gateway/claude-fable-5-2[1m]"])("prefers the exact picker match for default %s on a shared route", (model) => {
    const routed = "gateway/claude-fable-5-2[1m]";
    const models = parseClaudeModels({
      model,
      modelPicker: { replaceBuiltInOptions: true, options: [
        { model: "opus" }, { model: "other" },
        { model: "fable", label: "Fable tier" }, { model: routed, label: "Explicit model" },
      ] },
      env: { ANTHROPIC_DEFAULT_OPUS_MODEL: routed, ANTHROPIC_DEFAULT_FABLE_MODEL: routed },
    });
    expect(models.map(({ id }) => id)).toEqual([model, "other"]);
    expect(models[0]).toMatchObject({ isDefault: true, label: model === "fable" ? "Fable tier" : "Explicit model" });
    expect(models[1]).not.toHaveProperty("isDefault");
  });

  it("inserts a default absent from the picker before all six env keys", () => {
    const models = parseClaudeModels({
      modelPicker: { options: [{ model: " picker " }] }, model: " default ",
      env: {
        ANTHROPIC_DEFAULT_HAIKU_MODEL: "haiku", ANTHROPIC_DEFAULT_SONNET_MODEL: "sonnet",
        ANTHROPIC_DEFAULT_OPUS_MODEL: "opus", ANTHROPIC_DEFAULT_FABLE_MODEL: "fable",
        ANTHROPIC_SMALL_FAST_MODEL: "fast", ANTHROPIC_MODEL: "env-model",
      },
    });
    expect(models.map(({ id }) => id)).toEqual(["picker", "default", "env-model", "fast", "fable", "opus", "sonnet", "haiku"]);
    expect(models.filter((model) => "isDefault" in model)).toEqual([{ id: "default", label: "default", isDefault: true }]);
  });

  it("merges picker tiers with the same route, preserving the explicit default and the first DeepSeek entry", () => {
    const routed = "anyrouter/claude-fable-5-2[1m]";
    const deepseek = "gateway/deepseek[1m]";
    const models = parseClaudeModels({
      model: routed,
      effortLevel: "xhigh",
      modelPicker: { replaceBuiltInOptions: true, options: [
        { model: "opus", label: "Claude Fable 5.2 · Anyrouter", description: "Opus · via magpie" },
        { model: "sonnet", label: "DeepSeek", description: "Sonnet · via magpie" },
        { model: "haiku", label: "DeepSeek", description: "Haiku · via magpie" },
        { model: "fable", label: "Claude Fable 5.2 · Anyrouter", description: "Fable · via magpie" },
        { model: "plain", label: "Plain", description: "Kept as is" },
      ] },
      env: {
        ANTHROPIC_DEFAULT_OPUS_MODEL: routed,
        ANTHROPIC_DEFAULT_SONNET_MODEL: deepseek,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: deepseek,
        ANTHROPIC_DEFAULT_FABLE_MODEL: routed,
        CLAUDE_CODE_MODEL_CAPABILITIES: "anyrouter/claude-fable-5-2=effort,xhigh_effort,max_effort",
      },
    });
    expect(models.map(({ id, description }) => ({ id, description }))).toEqual([
      { id: routed, description: "Opus · via magpie" },
      { id: "sonnet", description: "Sonnet · via magpie · → " + deepseek },
      { id: "plain", description: "Kept as is" },
    ]);
    expect(models.filter(({ isDefault }) => isDefault).map(({ id }) => id)).toEqual([routed]);
    expect(models[0]?.thinkingOptions?.find((option) => option.isDefault)?.id).toBe("xhigh");
  });

  it("keeps picker routes with different context windows or fixed effort levels", () => {
    const models = parseClaudeModels({
      modelPicker: { replaceBuiltInOptions: true, options: [
        { model: "sonnet", label: "DeepSeek" }, { model: "haiku", label: "DeepSeek" },
        { model: "gateway/deepseek[1m]:max", label: "DeepSeek" },
      ] },
      env: {
        ANTHROPIC_DEFAULT_SONNET_MODEL: "gateway/deepseek[1m]",
        ANTHROPIC_DEFAULT_HAIKU_MODEL: "gateway/deepseek",
        CLAUDE_CODE_MODEL_CAPABILITIES: "gateway/deepseek=effort,max_effort",
      },
    });
    expect(models.map(({ id }) => id)).toEqual(["sonnet", "haiku", "gateway/deepseek[1m]:max"]);
    expect(models[2]?.thinkingOptions?.find((option) => option.isDefault)?.id).toBe("max");
  });

  it("leaves a tier description alone when no routing overrides it", () => {
    expect(parseClaudeModels({ modelPicker: { options: [{ model: "opus", description: " Opus " }] } }))
      .toStrictEqual([{ id: "opus", label: "opus", description: " Opus " }]);
  });

  it("preserves meaningful picker labels and descriptions, falling back for blank labels", () => {
    expect(parseClaudeModels({ modelPicker: { options: [
      { model: "labelled", label: " Label ", description: " Label  description  " },
      { model: "empty", label: "", description: "" },
      { model: "blank", label: "  " },
      { model: "unlabelled" },
      { model: "unlabelled", label: "Ignored", description: "Ignored" },
    ] } })).toStrictEqual([
      { id: "labelled", label: " Label ", description: " Label  description  " },
      { id: "empty", label: "empty", description: "" },
      { id: "blank", label: "blank" },
      { id: "unlabelled", label: "unlabelled" },
    ]);
  });

  it("supports settings without modelPicker and does not invent optional fields", () => {
    expect(parseClaudeModels({ model: " top ", env: { ANTHROPIC_MODEL: "env-model" } })).toStrictEqual([
      { id: "top", label: "top", isDefault: true }, { id: "env-model", label: "env-model" },
    ]);
  });

  it("does not choose an env or picker model as the default when model is absent or blank", () => {
    for (const model of [undefined, "", " \n "]) {
      expect(parseClaudeModels({ model, modelPicker: { options: [{ model: "picker" }] }, env: { ANTHROPIC_MODEL: "env-model" } }))
        .toStrictEqual([{ id: "picker", label: "picker" }, { id: "env-model", label: "env-model" }]);
    }
  });

  it("ignores non-string env values and blank model ids", () => {
    expect(parseClaudeModels({ model: " ", modelPicker: { options: [{ model: " \t " }] }, env: {
      ANTHROPIC_MODEL: 42, ANTHROPIC_SMALL_FAST_MODEL: false, ANTHROPIC_DEFAULT_FABLE_MODEL: null,
      ANTHROPIC_DEFAULT_OPUS_MODEL: {}, ANTHROPIC_DEFAULT_SONNET_MODEL: ["not-a-model"],
      ANTHROPIC_DEFAULT_HAIKU_MODEL: " \n ", CLAUDE_CODE_MODEL_CAPABILITIES: true,
    } })).toEqual([]);
    expect(parseClaudeModels({ model: "example", effortLevel: "max", env: { CLAUDE_CODE_MODEL_CAPABILITIES: 123 } }))
      .toStrictEqual([{ id: "example", label: "example", isDefault: true }]);
  });

  it.each([{}, { modelPicker: {} }, { modelPicker: { options: [] } }, { env: { ANTHROPIC_AUTH_TOKEN: token } }])(
    "accepts settings with no model entries: %j", (value) => {
      expect(parseClaudeModels(value)).toEqual([]);
    },
  );

  it("omits thinkingOptions when effort is missing or disabled while mapping matching models", () => {
    const models = parseClaudeModels({
      modelPicker: { options: [{ model: "a[1M]" }, { model: "b" }, { model: "c" }] },
      effortLevel: "low", env: { CLAUDE_CODE_MODEL_CAPABILITIES: "a=effort;b=effort,-effort;c=max_effort" },
    });
    expect(models[0]?.id).toBe("a[1M]");
    expect(models[0]?.thinkingOptions?.filter((option) => "isDefault" in option)).toEqual([{ id: "low", label: "Low", isDefault: true }]);
    expect(models[1]).not.toHaveProperty("thinkingOptions");
    expect(models[2]).not.toHaveProperty("thinkingOptions");
    expect(models.map((model) => PaseoModelSchema.parse(model))).toEqual(models);
  });

  it.each([
    [null, "settings"], [[], "settings"], [{ model: 12345 }, "model"], [{ effortLevel: false }, "effortLevel"],
    [{ env: [] }, "env"], [{ env: null }, "env"], [{ modelPicker: [] }, "modelPicker"],
    [{ modelPicker: { options: {} } }, "modelPicker.options"],
    [{ modelPicker: { options: [{}] } }, "modelPicker.options.0.model"],
    [{ modelPicker: { options: [{ model: "" }] } }, "modelPicker.options.0.model"],
    [{ modelPicker: { options: [{ model: "example", label: 12345 }] } }, "modelPicker.options.0.label"],
    [{ modelPicker: { options: [{ model: "example", description: false }] } }, "modelPicker.options.0.description"],
  ])("rejects invalid structure with a field path: %j", (value, path) => {
    try {
      parseClaudeModels(value);
      expect.fail("expected throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ModelSyncError);
      const diag = (error as ModelSyncError).diagnostic;
      expect(diag.code).toBe("invalid_source_schema");
      expect(diag.params?.detail).toContain(`${path}:`);
    }
  });

  it("reports all invalid field paths without quoting any supplied values", () => {
    try {
      parseClaudeModels({ model: 12345, effortLevel: false, env: { ANTHROPIC_AUTH_TOKEN: token } });
      expect.fail("expected throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ModelSyncError);
      const diag = (error as ModelSyncError).diagnostic;
      expect(diag.code).toBe("invalid_source_schema");
      expect(diag.params?.detail).toContain("model: Invalid input");
      expect(diag.params?.detail).toContain("effortLevel: Invalid input");
      expect(JSON.stringify(diag)).not.toContain(token);
    }
  });

  it("deduplicates explicit [1m] picker model against non-[1m] tier alias expansion, preferring [1m] and preserving isDefault", () => {
    const models = parseClaudeModels({
      model: "anyrouter/gemini-4-neon-cc-format",
      env: {
        ANTHROPIC_DEFAULT_OPUS_MODEL: "anyrouter/gemini-4-neon-cc-format",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "anyrouter/claude-sonnet-4-6",
      },
      modelPicker: {
        options: [
          {
            model: "anyrouter/gemini-4-neon-cc-format[1m]",
            label: "Gemini 4 Neon 1M",
            description: "Explicit 1M picker entry",
          },
          { model: "opus", label: "Opus" },
          { model: "sonnet", label: "Sonnet" },
        ],
      },
    });

    expect(models.map((m) => m.id)).toEqual([
      "anyrouter/gemini-4-neon-cc-format[1m]",
      "sonnet",
    ]);
    expect(models[0]).toMatchObject({
      id: "anyrouter/gemini-4-neon-cc-format[1m]",
      label: "Gemini 4 Neon 1M",
      isDefault: true,
    });
  });

  it("prefers explicit [1m] entry even when tier alias appears earlier in modelPicker.options", () => {
    const models = parseClaudeModels({
      model: "opus",
      env: {
        ANTHROPIC_DEFAULT_OPUS_MODEL: "anyrouter/gemini-4-neon-cc-format",
      },
      modelPicker: {
        options: [
          { model: "opus", label: "Opus" },
          {
            model: "anyrouter/gemini-4-neon-cc-format[1m]",
            label: "Gemini 4 Neon 1M",
          },
        ],
      },
    });

    expect(models).toEqual([
      {
        id: "anyrouter/gemini-4-neon-cc-format[1m]",
        label: "Gemini 4 Neon 1M",
        isDefault: true,
      },
    ]);
  });

  it("deduplicates tier alias when top-level default model itself carries [1m]", () => {
    const models = parseClaudeModels({
      model: "anyrouter/gemini-4-neon-cc-format[1m]",
      env: {
        ANTHROPIC_DEFAULT_OPUS_MODEL: "anyrouter/gemini-4-neon-cc-format",
      },
      modelPicker: {
        options: [{ model: "opus", label: "Opus" }],
      },
    });

    expect(models).toEqual([
      {
        id: "anyrouter/gemini-4-neon-cc-format[1m]",
        label: "anyrouter/gemini-4-neon-cc-format[1m]",
        isDefault: true,
      },
    ]);
  });

  it("keeps a single isDefault when both explicit foo[1m] and foo exist and defaultModel is foo", () => {
    const models = parseClaudeModels({
      model: "foo",
      modelPicker: {
        options: [{ model: "foo[1m]" }, { model: "foo" }],
      },
    });

    expect(models).toEqual([
      { id: "foo[1m]", label: "foo[1m]" },
      { id: "foo", label: "foo", isDefault: true },
    ]);
  });

  it("preserves explicit non-tier foo in replaceBuiltInOptions when top-level default is foo[1m]", () => {
    const models = parseClaudeModels({
      model: "foo[1m]",
      modelPicker: {
        replaceBuiltInOptions: true,
        options: [{ model: "foo", label: "Foo 200K" }],
      },
    });

    expect(models).toEqual([
      { id: "foo", label: "Foo 200K" },
      { id: "foo[1m]", label: "foo[1m]", isDefault: true },
    ]);
  });
});

describe("readClaudeSettingsFile", () => {
  it("reads JSON with a UTF-8 BOM", async () => {
    vi.mocked(readFile).mockResolvedValueOnce('\uFEFF{"model":"example"}');
    const path = join(fixtures, "claude", "settings.json");
    expect(await readClaudeSettingsFile(path)).toEqual({
      ok: true,
      models: [{ id: "example", label: "example", isDefault: true }],
      sources: [path],
    });
  });

  it("reads exactly settings.json in the supplied config directory and returns its source path", async () => {
    const dir = join(fixtures, "claude");
    const path = join(dir, "settings.json");
    const result = await readClaudeSettingsFile(path);
    expect(result).toEqual({ ok: true, models: parseClaudeModels(settings), sources: [path] });
    expect(readFile).toHaveBeenCalledExactlyOnceWith(path, "utf8");
    expect(JSON.stringify(result)).not.toContain(token);
    if (result.ok) expect(result.models.map((model) => PaseoModelSchema.parse(model))).toEqual(result.models);
  });

  it("reports file_missing for a missing file", async () => {
    const path = join(fixtures, "claude-missing", "settings.json");
    expect(await readClaudeSettingsFile(path)).toEqual({
      ok: false,
      error: { code: "file_missing", params: { path } },
    });
    expect(readFile).toHaveBeenCalledExactlyOnceWith(path, "utf8");
  });

  it.each([
    ["claude-invalid-json", "invalid_json"],
    ["claude-invalid-shape", "invalid_source_schema"],
  ])("reports %s without file contents or credentials", async (fixture, code) => {
    const path = join(fixtures, fixture, "settings.json");
    const result = await readClaudeSettingsFile(path);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe(code);
      expect(result.error.params?.path).toBe(path);
      const serialized = JSON.stringify(result);
      for (const value of [token, "ANTHROPIC_AUTH_TOKEN", "invalid-fixture-json", "private-default-model", "12345", "67890"]) {
        expect(serialized).not.toContain(value);
      }
      if (fixture === "claude-invalid-shape") {
        expect(result.error.params?.detail).toContain("effortLevel:");
        expect(result.error.params?.detail).toContain("modelPicker.options.0.model:");
        expect(result.error.params?.detail).toContain("modelPicker.options.0.label:");
      }
    }
  });

  it.each(["EACCES", undefined])("redacts read errors and reports only the file and code: %s", async (code) => {
    vi.mocked(readFile).mockRejectedValueOnce(Object.assign(new Error(`private file contents: ${token}`), { code }));
    const path = join(fixtures, "claude", "settings.json");
    const result = await readClaudeSettingsFile(path);
    expect(result).toEqual({
      ok: false,
      error: {
        code: "file_read_failed",
        params: code ? { path, reason: code } : { path },
      },
    });
    expect(JSON.stringify(result)).not.toContain(token);
  });
});
