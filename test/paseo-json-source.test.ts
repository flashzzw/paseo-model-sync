import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  parsePaseoJsonModels,
  paseoModelsJsonSourceAdapter,
} from "../server/sources/paseo-json";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "model-sync-paseo-json-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("parsePaseoJsonModels", () => {
  it("accepts both bare PaseoModel[] arrays and { models: PaseoModel[] } objects", () => {
    const list = [
      { id: "m1", label: "Model 1", isDefault: true },
      { id: "m2", label: "Model 2", thinkingOptions: [{ id: "high", label: "High" }] },
    ];
    expect(parsePaseoJsonModels(list)).toEqual(list);
    expect(parsePaseoJsonModels({ models: list })).toEqual(list);
  });
});

describe("paseoModelsJsonSourceAdapter", () => {
  it("reports source_path_required when no override path is provided", () => {
    const resolved = paseoModelsJsonSourceAdapter.locate({
      chain: [],
      home: "/home/tester",
      platform: "linux",
      env: {},
    });

    expect(resolved.origin).toBe("unresolved");
    if (resolved.origin !== "unresolved") expect.fail("expected unresolved");
    expect(resolved.error).toEqual({
      code: "source_path_required",
      params: { format: "paseo-models-json" },
    });
  });

  it("reads a configured Paseo models JSON file cleanly and redacts invalid content", async () => {
    const home = await makeTempDir();
    const validFile = join(home, "models.json");
    await writeFile(
      validFile,
      JSON.stringify({ models: [{ id: "gpt-4.1", label: "GPT-4.1", isDefault: true }] }),
    );

    const resolved = paseoModelsJsonSourceAdapter.locate({
      chain: [],
      overridePath: validFile,
      home,
      platform: "linux",
      env: {},
    });
    expect(resolved.origin).toBe("override");
    if (resolved.origin === "unresolved") expect.fail("expected resolved");
    expect(await resolved.paths()).toEqual([validFile]);
    expect(await resolved.read()).toEqual({
      ok: true,
      models: [{ id: "gpt-4.1", label: "GPT-4.1", isDefault: true }],
      sources: [validFile],
    });

    const badFile = join(home, "bad.json");
    await writeFile(badFile, JSON.stringify({ models: [{ id: "broken-secret-id" }] }));
    const badResolved = paseoModelsJsonSourceAdapter.locate({
      chain: [],
      overridePath: badFile,
      home,
      platform: "linux",
      env: {},
    });
    if (badResolved.origin === "unresolved") expect.fail("expected resolved");
    const badResult = await badResolved.read();
    expect(badResult.ok).toBe(false);
    if (!badResult.ok) {
      expect(badResult.error.code).toBe("invalid_source_schema");
      expect(JSON.stringify(badResult)).not.toContain("broken-secret-id");
    }
  });
});
