import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PaseoModelSchema } from "../shared/model";
import {
  antigravitySettingsPath,
  parseAntigravityModels,
  readAntigravitySource,
} from "../server/sources/antigravity";

const temporaryDirectories: string[] = [];

function settings(
  customModels: Record<string, unknown>,
  model?: string,
): Record<string, unknown> {
  return {
    ...(model !== undefined ? { model } : {}),
    customModelsConfig: { customModels },
  };
}

async function sourceFile(content: string | unknown): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "model-sync-antigravity-"));
  temporaryDirectories.push(home);
  const path = antigravitySettingsPath(home);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(
    (directory) => rm(directory, { recursive: true, force: true }),
  ));
});

describe("parseAntigravityModels", () => {
  it("maps actual model names and only the thinking presets present in the file", () => {
    const models = parseAntigravityModels(settings({
      "magpie/anygemini/gemini-4-neon": {
        apiProvider: "example",
        modelName: "anygemini/gemini-4-neon",
        label: "Source Label",
        unrelatedPrivateField: { token: "ignored" },
      },
      "magpie/anygemini/gemini-4-neon:high": {
        apiProvider: "example",
        modelName: "anygemini/gemini-4-neon",
        thinkingLevel: "high",
      },
      "magpie/anygemini/gemini-4-neon:xhigh": {
        apiProvider: "example",
        modelName: "anygemini/gemini-4-neon",
        thinkingLevel: "xhigh",
      },
    }, "magpie/anygemini/gemini-4-neon:high"));

    expect(models).toEqual([{
      id: "anygemini/gemini-4-neon",
      label: "Source Label",
      isDefault: true,
      thinkingOptions: [
        { id: "default", label: "Default" },
        { id: "high", label: "High", isDefault: true },
        { id: "xhigh", label: "Extra High" },
      ],
    }]);
    expect(models[0]?.thinkingOptions?.map(({ id }) => id)).not.toContain("medium");
    expect(PaseoModelSchema.parse(models[0])).toEqual(models[0]);
  });

  it("uses a colon preset separator and keeps nested model names intact", () => {
    const models = parseAntigravityModels(settings({
      "magpie/foo/bar": { modelName: "foo/bar" },
      "magpie/foo/bar:max": { modelName: "foo/bar", thinkingLevel: "max" },
    }, "magpie/foo/bar:max"));

    expect(models).toEqual([{
      id: "foo/bar",
      label: "foo/bar",
      isDefault: true,
      thinkingOptions: [
        { id: "default", label: "Default" },
        { id: "max", label: "Max", isDefault: true },
      ],
    }]);
  });

  it("selects default thinking when the configured model is a base alias or not Magpie", () => {
    const customModels = {
      "magpie/foo": { modelName: "foo" },
      "magpie/foo:high": { modelName: "foo", thinkingLevel: "high" },
    };

    for (const model of ["magpie/foo", "builtin/default", undefined]) {
      const [mapped] = parseAntigravityModels(settings(customModels, model));
      expect(mapped?.thinkingOptions).toEqual([
        { id: "default", label: "Default", isDefault: true },
        { id: "high", label: "High" },
      ]);
      expect(mapped?.isDefault).toBe(model === "magpie/foo" ? true : undefined);
    }
  });

  it("does not mark any Magpie model as default when model is absent", () => {
    const models = parseAntigravityModels(settings({
      "magpie/one": { modelName: "one" },
      "magpie/two": { modelName: "two" },
    }));

    expect(models.map((model) => model.isDefault)).toEqual([undefined, undefined]);
    expect(models.map((model) => model.thinkingOptions?.find(({ isDefault }) => isDefault)?.id))
      .toEqual(["default", "default"]);
  });

  it("preserves meaningful source labels and otherwise uses the exact model name", () => {
    const models = parseAntigravityModels(settings({
      "magpie/base-empty": { modelName: "base-empty", label: "" },
      "magpie/base-empty:high": { modelName: "base-empty", thinkingLevel: "high", label: "Preset Label" },
      "magpie/no-label": { modelName: "no-label", label: "  " },
    }));

    expect(models.map(({ id, label }) => ({ id, label }))).toEqual([
      { id: "base-empty", label: "Preset Label" },
      { id: "no-label", label: "no-label" },
    ]);
  });

  it("prefers a base row label over a preset row label", () => {
    const [model] = parseAntigravityModels(settings({
      "magpie/model": { modelName: "model", label: "Base Label" },
      "magpie/model:low": { modelName: "model", thinkingLevel: "low", label: "Preset Label" },
    }));

    expect(model?.label).toBe("Base Label");
  });

  it("ignores unrelated rows and private fields without applying a strict row schema", () => {
    expect(parseAntigravityModels(settings({
      "user/private": { unexpected: ["shape"] },
      "magpie/model": {
        modelName: "model",
        credential: { private: true },
        futureField: 42,
      },
    }))).toEqual([{
      id: "model",
      label: "model",
      thinkingOptions: [{ id: "default", label: "Default", isDefault: true }],
    }]);
  });

  it("accepts an explicitly empty custom model catalog", () => {
    expect(parseAntigravityModels(settings({}))).toEqual([]);
  });

  it("orders standard thinking levels consistently with the ACP picker", () => {
    const [model] = parseAntigravityModels(settings({
      "magpie/model:high": { modelName: "model", thinkingLevel: "high" },
      "magpie/model": { modelName: "model" },
      "magpie/model:xhigh": { modelName: "model", thinkingLevel: "xhigh" },
      "magpie/model:low": { modelName: "model", thinkingLevel: "low" },
      "magpie/model:medium": { modelName: "model", thinkingLevel: "medium" },
    }, "magpie/model:medium"));
    expect(model?.thinkingOptions?.map(({ id }) => id))
      .toEqual(["default", "low", "medium", "high", "xhigh"]);
    expect(model?.thinkingOptions?.find(({ isDefault }) => isDefault)?.id).toBe("medium");
  });

  it.each([
    ["missing customModelsConfig", {}],
    ["missing customModels", { customModelsConfig: {} }],
    ["customModels array", { customModelsConfig: { customModels: [] } }],
    ["empty modelName", settings({ "magpie/": { modelName: "" } })],
    ["wrong thinkingLevel type", settings({ "magpie/model": { modelName: "model", thinkingLevel: 3 } })],
    ["wrong label type", settings({ "magpie/model": { modelName: "model", label: false } })],
    ["non-object Magpie row", settings({ "magpie/model": "private row" })],
    ["base alias mismatch", settings({ "magpie/wrong": { modelName: "right" } })],
    ["preset alias mismatch", settings({ "magpie/model:high": { modelName: "model", thinkingLevel: "low" } })],
    ["preset without base row", settings({ "magpie/model:high": { modelName: "model", thinkingLevel: "high" } })],
    ["nonempty catalog without Magpie rows", settings({ "user/model": { modelName: "user/model" } })],
    ["unmatched selected Magpie alias", settings({ "magpie/model": { modelName: "model" } }, "magpie/model:high")],
    ["wrong top-level model type", { ...settings({ "magpie/model": { modelName: "model" } }), model: 42 }],
  ])("fails closed for %s", (_name, value) => {
    expect(() => parseAntigravityModels(value)).toThrow(/invalid_source_schema/);
  });

  it("does not include private row values in validation errors", () => {
    const privateValue = "{{SECRET_antigravity_private_value}}";
    try {
      parseAntigravityModels(settings({
        [`magpie/${privateValue}`]: { modelName: privateValue, label: 42 },
      }));
      expect.fail("expected throw");
    } catch (error) {
      expect(JSON.stringify(error)).not.toContain(privateValue);
    }
  });
});

describe("antigravitySettingsPath", () => {
  it("uses the canonical Magpie settings file", () => {
    expect(antigravitySettingsPath("/home/example")).toBe(
      join("/home/example", ".gemini", "antigravity-cli", "magpie-settings.json"),
    );
  });
});

describe("readAntigravitySource", () => {
  it("reads the supplied file and returns it as the source", async () => {
    const value = settings({
      "magpie/model": { modelName: "model" },
      "magpie/model:high": { modelName: "model", thinkingLevel: "high" },
    }, "magpie/model:high");
    const path = await sourceFile(value);

    expect(await readAntigravitySource(path)).toEqual({
      ok: true,
      models: parseAntigravityModels(value),
      sources: [path],
    });
  });

  it("reports a missing file without exposing unrelated filesystem content", async () => {
    const home = await mkdtemp(join(tmpdir(), "model-sync-antigravity-missing-"));
    temporaryDirectories.push(home);
    const path = antigravitySettingsPath(home);

    expect(await readAntigravitySource(path)).toEqual({
      ok: false,
      error: { code: "file_missing", params: { path } },
    });
  });

  it("reports invalid JSON with the path but without file contents", async () => {
    const privateValue = "{{SECRET_antigravity_invalid_json}}";
    const path = await sourceFile(`{ invalid: "${privateValue}"`);
    const result = await readAntigravitySource(path);

    expect(result).toEqual({ ok: false, error: { code: "invalid_json", params: { path } } });
    expect(JSON.stringify(result)).not.toContain(privateValue);
  });

  it("reports an invalid shape with the path but without row values", async () => {
    const privateValue = "{{SECRET_antigravity_invalid_shape}}";
    const path = await sourceFile(settings({
      "magpie/model": { modelName: privateValue, label: 42 },
    }));
    const result = await readAntigravitySource(path);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("invalid_source_schema");
      expect(result.error.params?.path).toBe(path);
      expect(JSON.stringify(result)).not.toContain(privateValue);
    }
  });
});
