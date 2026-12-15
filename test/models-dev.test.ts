import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildSuggestedPaseoModel,
  buildThinkingOptionsFromEfforts,
  formatCostPerMillion,
  formatTokenCount,
  pickDefaultEffort,
  suggestModelsDevProvider,
} from "../shared/models-dev";
import {
  createModelsDevService,
  parseModelsDevCatalog,
  type ModelsDevFetchFn,
} from "../server/models-dev";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "model-sync-mdev-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const SAMPLE_API_PAYLOAD = {
  openai: {
    id: "openai",
    name: "OpenAI",
    models: {
      "gpt-6.3-astra": {
        id: "gpt-6.3-astra",
        name: "GPT-6.3 Astra",
        description: "Frontier reasoning model for coding and analysis.",
        reasoning: true,
        reasoning_options: {
          type: "effort",
          values: ["low", "medium", "high", "xhigh", "max"],
        },
        limit: { context: 1050000, input: 922000, output: 128000 },
        cost: { input: 8, output: 40 },
        modalities: { input: ["text", "image"], output: ["text"] },
        release_date: "2026-09-01",
      },
      "gpt-5.4": {
        id: "gpt-5.4",
        name: "GPT-5.4",
        reasoning: true,
        reasoning_options: [
          {
            type: "effort",
            values: ["low", "medium", "high"],
          },
        ],
        limit: { context: 400000, output: 128000 },
        cost: { input: 2.5, output: 15 },
        release_date: "2026-03-01",
      },
    },
  },
  anthropic: {
    id: "anthropic",
    name: "Anthropic",
    models: {
      "claude-sonnet-5-5": {
        id: "claude-sonnet-5-5",
        name: "Claude Sonnet 5.5",
        reasoning: true,
        reasoning_options: {
          type: "effort",
          values: ["low", "medium", "high", "max"],
        },
        limit: { context: 1000000, output: 64000 },
        cost: { input: 3, output: 15 },
        release_date: "2026-06-01",
      },
      "claude-fast-legacy": {
        id: "claude-fast-legacy",
        name: "Claude Fast Legacy",
        reasoning: false,
        status: "deprecated",
        limit: { context: 200000, output: 8192 },
      },
    },
  },
};

function makeJsonResponse(body: unknown, init?: { status?: number; etag?: string }): Response {
  const headers = new Headers({ "content-type": "application/json" });
  if (init?.etag) headers.set("etag", init.etag);
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status: init?.status ?? 200,
    headers,
  });
}

describe("shared/models-dev pure helpers", () => {
  it("picks sensible default effort and constructs Paseo thinkingOptions", () => {
    expect(pickDefaultEffort(["low", "medium", "high", "xhigh", "max"])).toBe("medium");
    expect(pickDefaultEffort(["high", "xhigh"])).toBe("high");
    expect(pickDefaultEffort(["ultra"])).toBe("ultra");
    expect(pickDefaultEffort([])).toBeUndefined();

    expect(buildThinkingOptionsFromEfforts(["low", "medium", "xhigh", "ultra"], "xhigh")).toEqual([
      { id: "low", label: "Low" },
      { id: "medium", label: "Medium" },
      { id: "xhigh", label: "Extra High", isDefault: true },
      { id: "ultra", label: "Ultra" },
    ]);
    expect(buildThinkingOptionsFromEfforts([])).toBeUndefined();
  });

  it("maps Paseo provider IDs and baseProviders to models.dev provider IDs", () => {
    expect(suggestModelsDevProvider("codex")).toBe("openai");
    expect(suggestModelsDevProvider("codex-direct", "codex")).toBe("openai");
    expect(suggestModelsDevProvider("claude-work", "claude")).toBe("anthropic");
    expect(suggestModelsDevProvider("antigravity")).toBe("google");
    expect(suggestModelsDevProvider("copilot")).toBe("github-copilot");
    expect(suggestModelsDevProvider("opencode")).toBeUndefined();
  });

  it("formats token counts, pricing, and builds suggested PaseoModel", () => {
    expect(formatTokenCount(1_050_000)).toBe("1.05M");
    expect(formatTokenCount(128_000)).toBe("128K");
    expect(formatTokenCount(512)).toBe("512");
    expect(formatCostPerMillion(8, 40)).toBe("$8 / $40");
    expect(formatCostPerMillion(2.5, 15)).toBe("$2.5 / $15");

    const model = buildSuggestedPaseoModel({
      id: "gpt-6.3-astra",
      name: "GPT-6.3 Astra",
      description: "Frontier reasoning model",
      effortValues: ["low", "medium", "high", "xhigh", "max"],
    });
    expect(model).toEqual({
      id: "gpt-6.3-astra",
      label: "GPT-6.3 Astra",
      description: "Frontier reasoning model",
      thinkingOptions: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium", isDefault: true },
        { id: "high", label: "High" },
        { id: "xhigh", label: "Extra High" },
        { id: "max", label: "Max" },
      ],
    });
  });
});

describe("server/models-dev service", () => {
  it("parses models.dev payload and prioritizes major providers", () => {
    const parsed = parseModelsDevCatalog(SAMPLE_API_PAYLOAD);
    expect(parsed).toBeDefined();
    expect(parsed!.models).toHaveLength(4);
    expect(parsed!.providers.map((p) => p.id)).toEqual(["openai", "anthropic"]);

    const astra = parsed!.models.find((m) => m.id === "gpt-6.3-astra");
    expect(astra?.providerId).toBe("openai");
    expect(astra?.effortValues).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(astra?.contextLimit).toBe(1_050_000);
    expect(astra?.costInput).toBe(8);
  });

  it("fetches on demand, caches to disk, serves warm cache, and ranks exact matches first", async () => {
    const dir = await makeTempDir();
    const cachePath = join(dir, "models-dev-cache.json");
    let fetchCount = 0;
    let clock = 1_700_000_000_000;

    const fetchFn: ModelsDevFetchFn = async () => {
      fetchCount += 1;
      return makeJsonResponse(SAMPLE_API_PAYLOAD, { etag: '"v1"' });
    };

    const service = createModelsDevService({
      cachePath,
      fetchFn,
      now: () => new Date(clock),
      ttlMs: 60_000,
    });

    const first = await service.search({ query: "gpt-6.3-astra", provider: "openai" });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(fetchCount).toBe(1);
    expect(first.stale).toBe(false);
    expect(first.items[0]?.id).toBe("gpt-6.3-astra");
    expect(
      first.items[0]?.suggestedModel.thinkingOptions?.find((o) => o.isDefault)?.id,
    ).toBe("medium");
    expect(first.items[0]?.suggestedModel.metadata).toEqual({
      contextLimit: 1_050_000,
      inputLimit: 922_000,
      outputLimit: 128_000,
      costInput: 8,
      costOutput: 40,
      modalitiesInput: ["text", "image"],
      modalitiesOutput: ["text"],
    });
    expect(first.totalModels).toBe(4);

    // Disk cache should be written cleanly.
    const rawDisk = JSON.parse(await readFile(cachePath, "utf8")) as { etag?: string };
    expect(rawDisk.etag).toBe('"v1"');

    // Warm search within TTL must not call fetchFn again.
    clock += 10_000;
    const second = await service.search({ query: "claude" });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(fetchCount).toBe(1);
    expect(second.stale).toBe(false);
    expect(second.items.map((m) => m.id)).toContain("claude-sonnet-5-5");

    // A fresh service instance pointing at the same cachePath loads from disk without fetching.
    const service2 = createModelsDevService({
      cachePath,
      fetchFn,
      now: () => new Date(clock),
      ttlMs: 60_000,
    });
    const fromDisk = await service2.search({ provider: "openai", limit: 10 });
    expect(fromDisk.ok).toBe(true);
    expect(fetchCount).toBe(1);
    expect(fromDisk.ok && fromDisk.items.find((item) => item.id === "gpt-6.3-astra")?.suggestedModel.metadata)
      .toEqual(first.items[0]?.suggestedModel.metadata);
  });

  it("supports ETag 304 on forceRefresh and deduplicates concurrent fetches (single-flight)", async () => {
    const dir = await makeTempDir();
    const cachePath = join(dir, "models-dev-cache.json");
    let fetchCount = 0;
    const seenEtags: (string | null)[] = [];
    let clock = 1_700_000_000_000;

    const fetchFn: ModelsDevFetchFn = async (_url, init) => {
      fetchCount += 1;
      const headers = new Headers(init?.headers);
      const ifNoneMatch = headers.get("if-none-match");
      seenEtags.push(ifNoneMatch);
      await new Promise((r) => setTimeout(r, 15));
      if (ifNoneMatch === '"etag-1"') {
        return new Response(null, { status: 304, headers: { etag: '"etag-1"' } });
      }
      return makeJsonResponse(SAMPLE_API_PAYLOAD, { etag: '"etag-1"' });
    };

    const service = createModelsDevService({
      cachePath,
      fetchFn,
      now: () => new Date(clock),
      ttlMs: 60_000,
    });

    // Two simultaneous cold searches trigger only one network fetch.
    const [a, b] = await Promise.all([
      service.search({ query: "astra" }),
      service.search({ query: "sonnet" }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    expect(fetchCount).toBe(1);

    // Force refresh sends If-None-Match and accepts 304.
    clock += 5_000;
    const refreshed = await service.search({ query: "astra", forceRefresh: true });
    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) return;
    expect(fetchCount).toBe(2);
    expect(seenEtags[1]).toBe('"etag-1"');
    expect(refreshed.stale).toBe(false);
    expect(refreshed.fetchedAt).toBe(new Date(clock).toISOString());
  });

  it("falls back to stale cache on refresh failure, and returns structured error on cold failure or invalid payload", async () => {
    const dir = await makeTempDir();
    const cachePath = join(dir, "models-dev-cache.json");
    let failNext = false;
    let clock = 1_700_000_000_000;

    const fetchFn: ModelsDevFetchFn = async () => {
      if (failNext) throw new Error("network down");
      return makeJsonResponse(SAMPLE_API_PAYLOAD);
    };

    const service = createModelsDevService({
      cachePath,
      fetchFn,
      now: () => new Date(clock),
      ttlMs: 1_000,
    });

    const initial = await service.search({ query: "gpt-6.3-astra" });
    expect(initial.ok).toBe(true);

    // Expire cache and simulate network outage -> stale fallback.
    clock += 5_000;
    failNext = true;
    const stale = await service.search({ query: "gpt-6.3-astra" });
    expect(stale.ok).toBe(true);
    if (!stale.ok) return;
    expect(stale.stale).toBe(true);
    expect(stale.warning?.code).toBe("models_dev_fetch_failed");
    expect(stale.items[0]?.id).toBe("gpt-6.3-astra");

    // Cold-start failure -> structured error.
    const coldFailService = createModelsDevService({
      cachePath: join(dir, "cold.json"),
      fetchFn: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    const coldRes = await coldFailService.search({ query: "gpt" });
    expect(coldRes.ok).toBe(false);
    if (coldRes.ok) return;
    expect(coldRes.error.code).toBe("models_dev_fetch_failed");

    // Invalid payload -> models_dev_invalid_payload.
    const badPayloadService = createModelsDevService({
      cachePath: join(dir, "bad.json"),
      fetchFn: async () => makeJsonResponse({ notAProvider: "oops" }),
    });
    const badRes = await badPayloadService.search({ query: "gpt" });
    expect(badRes.ok).toBe(false);
    if (badRes.ok) return;
    expect(badRes.error.code).toBe("models_dev_invalid_payload");
  });
});
