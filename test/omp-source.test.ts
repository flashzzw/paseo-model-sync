import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PaseoModelSchema } from "../shared/model";
import { ompSourceAdapter, parseOmpModels } from "../server/sources/omp";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "model-sync-omp-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("parseOmpModels", () => {
  it("parses OMP models YAML structure with modelRoles.default and reasoning levels", () => {
    const models = parseOmpModels(
      {
        providers: {
          anthropic: {
            apiKey: "sk-omp-secret",
            models: [
              { id: "claude-sonnet", name: "Claude Sonnet", reasoning: true },
              { id: "claude-opus", name: "Claude Opus", reasoning: true },
              { id: "claude-haiku", name: "Claude Haiku" },
            ],
          },
        },
      },
      {
        modelRoles: { default: "anthropic/claude-sonnet:xhigh" },
        defaultThinkingLevel: "high",
      },
    );

    expect(models).toEqual([
      {
        id: "anthropic/claude-sonnet",
        label: "Claude Sonnet",
        description: "anthropic",
        isDefault: true,
        thinkingOptions: [
          { id: "auto", label: "Auto" },
          { id: "off", label: "Off" },
          { id: "minimal", label: "Minimal" },
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High" },
          { id: "xhigh", label: "Extra High", isDefault: true },
          { id: "max", label: "Max" },
        ],
      },
      {
        id: "anthropic/claude-opus",
        label: "Claude Opus",
        description: "anthropic",
        thinkingOptions: [
          { id: "auto", label: "Auto" },
          { id: "off", label: "Off" },
          { id: "minimal", label: "Minimal" },
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High", isDefault: true },
          { id: "xhigh", label: "Extra High" },
          { id: "max", label: "Max" },
        ],
      },
      {
        id: "anthropic/claude-haiku",
        label: "Claude Haiku",
        description: "anthropic",
      },
    ]);
    expect(JSON.stringify(models)).not.toContain("sk-omp-secret");
    for (const model of models) expect(PaseoModelSchema.parse(model)).toEqual(model);
  });
});

describe("ompSourceAdapter", () => {
  it("discovers models.yml and optional config.yml in ~/.omp/agent", async () => {
    const home = await makeTempDir();
    const agentDir = join(home, ".omp", "agent");
    await mkdir(agentDir, { recursive: true });
    await writeFile(
      join(agentDir, "models.yml"),
      [
        "providers:",
        "  acme:",
        "    apiKey: top-secret-key",
        "    models:",
        "      - id: coder-1",
        "        name: Coder 1",
        "        reasoning: true",
      ].join("\n"),
    );
    await writeFile(
      join(agentDir, "config.yml"),
      [
        "modelRoles:",
        "  default: acme/coder-1",
        "defaultThinkingLevel: medium",
      ].join("\n"),
    );

    const resolved = ompSourceAdapter.locate({
      chain: [],
      home,
      platform: "linux",
      env: {},
    });

    expect(resolved.origin).toBe("default");
    if (resolved.origin === "unresolved") expect.fail("expected resolved");
    const result = await resolved.read();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.sources).toEqual([join(agentDir, "models.yml"), join(agentDir, "config.yml")]);
      expect(result.models[0]).toMatchObject({
        id: "acme/coder-1",
        label: "Coder 1",
        isDefault: true,
      });
      expect(result.models[0]?.thinkingOptions?.find((o) => o.isDefault)?.id).toBe("medium");
      expect(JSON.stringify(result)).not.toContain("top-secret-key");
    }
  });

  it("supports OMP_PROFILE directory resolution and blocks path traversal profiles", async () => {
    const home = await makeTempDir();
    const workDir = join(home, ".omp", "profiles", "work", "agent");
    await mkdir(workDir, { recursive: true });
    await writeFile(
      join(workDir, "models.yaml"),
      "providers:\n  work:\n    models:\n      - id: m1\n",
    );

    const valid = ompSourceAdapter.locate({
      chain: [],
      home,
      platform: "linux",
      env: { OMP_PROFILE: "work" },
    });
    expect(valid.origin).toBe("daemon");
    if (valid.origin === "unresolved") expect.fail("expected resolved");
    const validResult = await valid.read();
    expect(validResult.ok).toBe(true);

    const unsafe = ompSourceAdapter.locate({
      chain: [],
      home,
      platform: "linux",
      env: { OMP_PROFILE: "../../etc" },
    });
    expect(unsafe.origin).toBe("unresolved");
    if (unsafe.origin !== "unresolved") expect.fail("expected unresolved");
    expect(unsafe.error).toEqual({
      code: "source_env_invalid_profile",
      params: { variable: "OMP_PROFILE" },
    });

    const unsafeConfigDir = ompSourceAdapter.locate({
      chain: [],
      home,
      platform: "linux",
      env: { PI_CONFIG_DIR: "../../etc" },
    });
    expect(unsafeConfigDir.origin).toBe("unresolved");
    if (unsafeConfigDir.origin !== "unresolved") expect.fail("expected unresolved");
    expect(unsafeConfigDir.error).toEqual({
      code: "source_env_not_absolute",
      params: { variable: "PI_CONFIG_DIR" },
    });

    const unsafeWinDevice = ompSourceAdapter.locate({
      chain: [],
      home: "C:\\Users\\tester",
      platform: "win32",
      env: { PI_CONFIG_DIR: "\\\\.\\pipe\\x" },
    });
    expect(unsafeWinDevice.origin).toBe("unresolved");
    if (unsafeWinDevice.origin !== "unresolved") expect.fail("expected unresolved");
    expect(unsafeWinDevice.error).toEqual({
      code: "source_env_not_absolute",
      params: { variable: "PI_CONFIG_DIR" },
    });
  });

  it("redacts malformed YAML errors without exposing secret contents", async () => {
    const home = await makeTempDir();
    const file = join(home, "broken.yml");
    const secret = "SECRET_OMP_TOKEN_999";
    await writeFile(file, `providers:\n  x: [unterminated "${secret}"`);

    const resolved = ompSourceAdapter.locate({
      chain: [],
      overridePath: file,
      home,
      platform: "linux",
      env: {},
    });
    if (resolved.origin === "unresolved") expect.fail("expected resolved override");
    const result = await resolved.read();
    expect(result).toEqual({
      ok: false,
      error: { code: "invalid_yaml", params: { path: file } },
    });
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});
