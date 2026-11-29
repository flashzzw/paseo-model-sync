import { mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOwnershipStore } from "../server/ownership";

vi.mock("node:fs/promises", async (importOriginal) => {
  const filesystem = await importOriginal<typeof import("node:fs/promises")>();
  return { ...filesystem, rename: vi.fn(filesystem.rename) };
});

const temporaryDirectories: string[] = [];

async function makeTemporaryDirectory(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "paseo-model-sync-ownership-"));
  temporaryDirectories.push(dir);
  return dir;
}

function ownershipPath(dir: string): string {
  return join(dir, "ownership.json");
}

async function readOwnership(dir: string): Promise<unknown> {
  return JSON.parse(await readFile(ownershipPath(dir), "utf8"));
}

afterEach(async () => {
  vi.clearAllMocks();
  const dirs = temporaryDirectories.splice(0);
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("createOwnershipStore", () => {
  it("returns undefined without creating a file when ownership.json is missing", async () => {
    const dir = await makeTemporaryDirectory();
    const store = createOwnershipStore(dir);

    await expect(store.read("codex", "models")).resolves.toBeUndefined();
    await expect(store.read("claude", "additionalModels")).resolves.toBeUndefined();
    await expect(readdir(dir)).resolves.toEqual([]);

    await store.write("codex", "models", []);
    await expect(store.read("codex", "models")).resolves.toEqual([]);
    await expect(readOwnership(dir)).resolves.toEqual({
      version: 1,
      providers: { codex: { models: [] } },
    });
  });

  it("throws a fixed error for corrupt JSON and leaves the file untouched", async () => {
    const dir = await makeTemporaryDirectory();
    const original = '{"version":1,"providers":{"codex":{"models":["secret-model-id"]}';
    await writeFile(ownershipPath(dir), original, "utf8");
    const store = createOwnershipStore(dir);

    for (const readOrWrite of [
      () => store.read("codex", "models"),
      () => store.write("codex", "models", ["replacement"]),
    ]) {
      try {
        await readOrWrite();
        throw new Error("Expected ownership access to fail");
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe("Invalid ownership file");
      }
    }

    await expect(readFile(ownershipPath(dir), "utf8")).resolves.toBe(original);
  });

  it.each([
    ["a missing providers object", { version: 1 }],
    ["an unsupported version", { version: 2, providers: {} }],
    ["an unknown provider", { version: 1, providers: { other: { models: [] } } }],
    ["an unknown target", { version: 1, providers: { codex: { chat: [] } } }],
    ["a non-array target", { version: 1, providers: { codex: { models: "secret-id" } } }],
    ["an empty model id", { version: 1, providers: { codex: { models: [""] } } }],
    ["duplicate model ids", { version: 1, providers: { codex: { models: ["same", "same"] } } }],
    ["an unknown provider field", { version: 1, providers: { codex: { models: [], secret: "leak" } } }],
  ])("rejects %s with the fixed error", async (_label, document) => {
    const dir = await makeTemporaryDirectory();
    const original = JSON.stringify(document);
    await writeFile(ownershipPath(dir), original, "utf8");
    const store = createOwnershipStore(dir);

    await expect(store.read("codex", "models")).rejects.toThrow("Invalid ownership file");
    try {
      await store.read("codex", "models");
    } catch (error) {
      expect((error as Error).message).toBe("Invalid ownership file");
    }
    await expect(store.write("codex", "models", ["replacement"])).rejects.toThrow(
      "Invalid ownership file",
    );
    await expect(readFile(ownershipPath(dir), "utf8")).resolves.toBe(original);
  });

  it("preserves every other provider and target when writing", async () => {
    const dir = await makeTemporaryDirectory();
    await writeFile(ownershipPath(dir), JSON.stringify({
      version: 1,
      providers: {
        codex: {
          models: ["old-codex"],
          additionalModels: ["codex-extra"],
        },
        claude: {
          models: ["claude-full"],
          additionalModels: ["claude-extra"],
        },
      },
    }), "utf8");
    const store = createOwnershipStore(dir);

    await store.write("codex", "models", ["new-codex"]);
    await store.write("claude", "additionalModels", ["new-claude"]);

    await expect(store.read("codex", "models")).resolves.toEqual(["new-codex"]);
    await expect(store.read("codex", "additionalModels")).resolves.toEqual(["codex-extra"]);
    await expect(store.read("claude", "models")).resolves.toEqual(["claude-full"]);
    await expect(store.read("claude", "additionalModels")).resolves.toEqual(["new-claude"]);
    await expect(readOwnership(dir)).resolves.toEqual({
      version: 1,
      providers: {
        codex: {
          models: ["new-codex"],
          additionalModels: ["codex-extra"],
        },
        claude: {
          models: ["claude-full"],
          additionalModels: ["new-claude"],
        },
      },
    });
  });

  it("creates directories, writes the exact structure with mode 0600, and leaves no temporary file", async () => {
    const root = await makeTemporaryDirectory();
    const dir = join(root, "nested", "plugin-data", "model-sync");
    const store = createOwnershipStore(dir);

    await store.write("codex", "models", ["alpha", "beta"]);

    await expect(store.read("codex", "models")).resolves.toEqual(["alpha", "beta"]);
    await expect(readOwnership(dir)).resolves.toEqual({
      version: 1,
      providers: { codex: { models: ["alpha", "beta"] } },
    });
    const metadata = await stat(ownershipPath(dir));
    expect(metadata.mode & 0o777).toBe(0o600);
    await expect(readdir(dir)).resolves.toEqual(["ownership.json"]);
  });

  it("leaves the old file intact and cleans up its temporary file when rename fails", async () => {
    const dir = await makeTemporaryDirectory();
    const store = createOwnershipStore(dir);
    await store.write("codex", "models", ["old"]);
    const original = await readFile(ownershipPath(dir), "utf8");
    vi.mocked(rename).mockRejectedValueOnce(new Error("private-file-contents"));

    await expect(store.write("codex", "models", ["new"])).rejects.toThrow(/^Unable to write ownership file$/);
    await expect(readFile(ownershipPath(dir), "utf8")).resolves.toBe(original);
    await expect(readdir(dir)).resolves.toEqual(["ownership.json"]);
  });

  it.each([
    ["an empty id", ["valid", ""]],
    ["duplicate ids", ["same", "same"]],
  ])("rejects %s without changing the file", async (_label, ids) => {
    const dir = await makeTemporaryDirectory();
    await writeFile(ownershipPath(dir), JSON.stringify({
      version: 1,
      providers: { codex: { models: ["existing"] } },
    }), "utf8");
    const store = createOwnershipStore(dir);

    await expect(store.write("codex", "models", ids)).rejects.toThrow(
      "Invalid ownership model ids",
    );
    await expect(readOwnership(dir)).resolves.toEqual({
      version: 1,
      providers: { codex: { models: ["existing"] } },
    });
  });
});
