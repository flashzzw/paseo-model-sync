import { describe, expect, it } from "vitest";
import {
  filterModels,
  parseAllProviderCatalogs,
  parseProviderCatalog,
  summarizeCatalogCounts,
  type ProviderSnapshot,
} from "../client/catalog";
import {
  describeProviderOutcome,
  diffCounts,
  errorMessage,
  formatTimestamp,
  isModelDiffField,
  phaseTone,
  resultChangeNotices,
  summarizeOperationToast,
} from "../client/format";
import { messages } from "../client/messages";

function flattenEntries(record: Record<string, unknown>, prefix = ""): [string, string][] {
  const entries: [string, string][] = [];
  for (const [key, value] of Object.entries(record)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      entries.push([path, value]);
    } else if (value && typeof value === "object") {
      entries.push(...flattenEntries(value as Record<string, unknown>, path));
    }
  }
  return entries.sort(([a], [b]) => a.localeCompare(b));
}

describe("client translations", () => {
  it("provides complete non-empty matching key sets across en, zh, and zh-CN", () => {
    const enEntries = flattenEntries(messages.resources.en as unknown as Record<string, unknown>);
    const zhEntries = flattenEntries(messages.resources.zh as unknown as Record<string, unknown>);
    const zhCnEntries = flattenEntries(messages.resources["zh-CN"] as unknown as Record<string, unknown>);

    expect(enEntries.length).toBeGreaterThan(50);
    expect(zhEntries.map(([k]) => k)).toEqual(enEntries.map(([k]) => k));
    expect(zhCnEntries.map(([k]) => k)).toEqual(enEntries.map(([k]) => k));

    for (const [, value] of [...enEntries, ...zhEntries, ...zhCnEntries]) {
      expect(value.trim().length).toBeGreaterThan(0);
    }
  });

  it("constructs valid screen title and interpolated messages", () => {
    expect(() => messages.message("screen.title")).not.toThrow();
    expect(() => messages.message("diff.chipAdded", { count: 3 })).not.toThrow();
    expect(() => messages.message("overview.statusErrorMessage", { error: "offline" })).not.toThrow();
  });

  it("lists all supported providers and describes full-replacement sync", () => {
    const en = messages.resources.en;
    const zh = messages.resources.zh as unknown as typeof en;

    expect(Object.keys(en.providers)).toEqual([
      "claude",
      "codex",
      "antigravity",
    ]);
    expect(Object.keys(zh.providers)).toEqual([
      "claude",
      "codex",
      "antigravity",
    ]);
    expect(en.providers.antigravity).toBe("Antigravity");
    expect(en).not.toHaveProperty("targets");
    expect(zh).not.toHaveProperty("targets");
    expect(en.providersSection.info).toContain("replaces");
    expect(zh.providersSection.info).toContain("替换");
  });
});

describe("client format helpers", () => {
  it("formats same-day timestamps as time-only and earlier days with date + time", () => {
    const now = new Date(2026, 10, 30, 14, 30, 0);
    const sameDay = new Date(2026, 10, 30, 9, 5, 12).toISOString();
    const previousDay = new Date(2026, 10, 29, 18, 45, 0).toISOString();

    expect(formatTimestamp(undefined, "zh-CN", now)).toBeUndefined();
    expect(formatTimestamp("not-a-date", "zh-CN", now)).toBe("not-a-date");
    expect(formatTimestamp(sameDay, "en-US", now)).toBe("09:05:12");
    expect(formatTimestamp(previousDay, "zh-CN", now)).toContain("18:45");
    expect(formatTimestamp(previousDay, "zh-CN", now)).toContain("29");
  });

  it("maps runtime phases and enabled state to semantic tones", () => {
    expect(phaseTone("synced", true)).toBe("success");
    expect(phaseTone("synced", false)).toBe("muted");
    expect(phaseTone("waiting", true)).toBe("accent");
    expect(phaseTone("paused", true)).toBe("warning");
    expect(phaseTone("error", true)).toBe("danger");
    expect(phaseTone("idle", true)).toBe("muted");
  });

  it("identifies known diff fields and computes counts", () => {
    expect(isModelDiffField("label")).toBe(true);
    expect(isModelDiffField("thinkingOptions")).toBe(true);
    expect(isModelDiffField("unknown")).toBe(false);

    expect(
      diffCounts({
        added: ["a"],
        changed: [{ id: "b", fields: ["label"] }],
        removed: [],
        kept: ["c", "d"],
        unchanged: ["e"],
      }),
    ).toEqual({ added: 1, changed: 1, removed: 0, kept: 2, unchanged: 1 });
  });

  it("describes optional cleanup and ordering changes and accepts older payloads", () => {
    expect(resultChangeNotices({}, true)).toEqual([]);
    expect(resultChangeNotices({ reordered: false, clearsAdditionalModels: false }, false)).toEqual([]);
    expect(resultChangeNotices({ reordered: true }, true)).toEqual(["reorderedPreview"]);
    expect(resultChangeNotices({ reordered: true }, false)).toEqual(["reorderedApplied"]);
    expect(resultChangeNotices({ clearsAdditionalModels: true }, true)).toEqual([
      "cleanupPreview",
    ]);
    expect(
      resultChangeNotices({ clearsAdditionalModels: true, reordered: true }, false),
    ).toEqual(["cleanupApplied", "reorderedApplied"]);
  });

  it("picks accurate toast summaries for preview, dry-run sync, sync, up-to-date, and partial error", () => {
    expect(
      summarizeOperationToast({
        kind: "preview",
        data: { dryRun: true, results: [] },
      }),
    ).toEqual({ variant: "info", key: "previewCompleted" });

    expect(
      summarizeOperationToast({
        kind: "sync",
        data: { dryRun: true, results: [] },
      }),
    ).toEqual({ variant: "info", key: "previewCompleted" });

    expect(
      summarizeOperationToast({
        kind: "sync",
        data: {
          dryRun: false,
          results: [{
            status: "ok",
            provider: "codex",
            target: "models",
            sources: [],
            summary: "",
            models: [{ change: "added", model: { id: "a", label: "A" } }],
            added: ["a"],
            removed: [],
            changed: [],
            unchanged: [],
            kept: [],
            written: true,
          }],
        },
      }),
    ).toEqual({ variant: "success", key: "syncWritten" });

    expect(
      summarizeOperationToast({
        kind: "sync",
        data: {
          dryRun: false,
          results: [{
            status: "ok",
            provider: "codex",
            target: "models",
            sources: [],
            summary: "",
            models: [{ change: "unchanged", model: { id: "a", label: "A" } }],
            added: [],
            removed: [],
            changed: [],
            unchanged: ["a"],
            kept: [],
            written: false,
          }],
        },
      }),
    ).toEqual({ variant: "info", key: "syncUpToDate" });

    expect(
      summarizeOperationToast({
        kind: "sync",
        data: {
          dryRun: false,
          results: [{ status: "error", provider: "claude", error: "broken" }],
        },
      }),
    ).toEqual({ variant: "warning", key: "operationPartialError" });
  });

  it("extracts readable error messages from unknown throwables", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage("plain")).toBe("plain");
  });

  it("describes per-provider operation outcomes accurately including no-op previews", () => {
    const baseOk = {
      status: "ok" as const,
      provider: "claude" as const,
      target: "models" as const,
      sources: [],
      summary: "",
      models: [{ change: "unchanged" as const, model: { id: "a", label: "A" } }],
      added: [],
      removed: [],
      changed: [],
      unchanged: ["a"],
      kept: [],
    };

    expect(
      describeProviderOutcome({ kind: "preview", dryRun: true, result: baseOk, updatedAt: 1 }),
    ).toEqual({ key: "outcomeUpToDate", tone: "success", isPreview: true, hasChanges: false });

    expect(
      describeProviderOutcome({
        kind: "preview",
        dryRun: true,
        result: { ...baseOk, added: ["b"] },
        updatedAt: 1,
      }),
    ).toEqual({ key: "outcomePreview", tone: "accent", isPreview: true, hasChanges: true });

    expect(
      describeProviderOutcome({
        kind: "sync",
        dryRun: false,
        result: { ...baseOk, written: true },
        updatedAt: 1,
      }),
    ).toEqual({ key: "outcomeWritten", tone: "success", isPreview: false, hasChanges: true });

    expect(
      describeProviderOutcome({
        kind: "sync",
        dryRun: false,
        result: { ...baseOk, written: false },
        updatedAt: 1,
      }),
    ).toEqual({ key: "outcomeUpToDate", tone: "muted", isPreview: false, hasChanges: false });

    expect(
      describeProviderOutcome({
        kind: "preview",
        dryRun: true,
        result: { status: "skipped", provider: "codex", reason: "disabled" },
        updatedAt: 1,
      }),
    ).toEqual({ key: "outcomeSkipped", tone: "muted", isPreview: true, hasChanges: false });

    expect(
      describeProviderOutcome({
        kind: "sync",
        dryRun: false,
        result: { status: "error", provider: "codex", error: "boom" },
        updatedAt: 1,
      }),
    ).toEqual({ key: "outcomeError", tone: "danger", isPreview: false, hasChanges: false });
  });
});

describe("client catalog helpers", () => {
  it("parses explicit models, additionalModels overlay, and redacts non-model fields from raw JSON", () => {
    const config = {
      providers: {
        claude: {
          enabled: false,
          env: { ANTHROPIC_API_KEY: "sk-secret" },
          models: [
            {
              id: "claude-opus-4-5",
              label: "Opus 4.5",
              description: "Routed → claude-opus-4-5",
              isDefault: true,
              thinkingOptions: [
                { id: "low", label: "Low" },
                { id: "high", label: "High", isDefault: true },
              ],
            },
          ],
          additionalModels: [{ id: "extra", label: "Extra Model" }],
        },
      },
    };

    const catalog = parseProviderCatalog(config, undefined, "claude");
    expect(catalog.sourceKind).toBe("configured");
    expect(catalog.primaryModels).toHaveLength(1);
    expect(catalog.additionalModels).toHaveLength(1);
    expect(catalog.hasAdditionalOverlay).toBe(true);
    expect(catalog.defaultModel?.id).toBe("claude-opus-4-5");
    expect(catalog.providerDisabledInPaseo).toBe(true);
    expect(catalog.rawConfigJson).toContain("claude-opus-4-5");
    expect(catalog.rawConfigJson).toContain("additionalModels");
    expect(catalog.rawConfigJson).not.toContain("sk-secret");
    expect(catalog.rawConfigJson).not.toContain("ANTHROPIC_API_KEY");
  });

  it("falls back to discovered snapshot models when config models are unset or empty", () => {
    const snapshot = {
      entries: [
        {
          provider: "codex",
          status: "available",
          enabled: true,
          models: [
            {
              provider: "codex",
              id: "gpt-5.3-codex",
              label: "GPT-5.3 Codex",
              isDefault: true,
              defaultThinkingOptionId: "medium",
              thinkingOptions: [
                { id: "low", label: "Low" },
                { id: "medium", label: "Medium" },
              ],
            },
          ],
        },
      ],
    } as unknown as ProviderSnapshot;

    const unsetCatalog = parseProviderCatalog({ providers: {} }, snapshot, "codex");
    expect(unsetCatalog.sourceKind).toBe("discovered");
    expect(unsetCatalog.hasExplicitEmptyModels).toBe(false);
    expect(unsetCatalog.primaryModels[0]?.id).toBe("gpt-5.3-codex");
    expect(unsetCatalog.primaryModels[0]?.thinkingOptions?.[1]?.isDefault).toBe(true);

    const emptyCatalog = parseProviderCatalog(
      { providers: { codex: { models: [] } } },
      snapshot,
      "codex",
    );
    expect(emptyCatalog.sourceKind).toBe("discovered");
    expect(emptyCatalog.hasExplicitEmptyModels).toBe(true);
    expect(emptyCatalog.primaryModels).toHaveLength(1);
  });

  it("reports invalid config without throwing", () => {
    const catalog = parseProviderCatalog(
      { providers: { antigravity: { models: [{ id: "broken" }] } } },
      undefined,
      "antigravity",
    );
    expect(catalog.sourceKind).toBe("invalid");
    expect(catalog.configured.state).toBe("invalid");
    if (catalog.configured.state === "invalid") {
      expect(catalog.configured.error).toContain("label");
    }
  });

  it("filters models by label, id, description, and thinking options", () => {
    const models = [
      {
        id: "claude-opus-4-5",
        label: "Opus",
        description: "→ routed-opus",
        thinkingOptions: [{ id: "max", label: "Max" }],
      },
      {
        id: "claude-haiku-4-5",
        label: "Haiku",
        description: "Fast model",
      },
    ];

    expect(filterModels(models, "")).toHaveLength(2);
    expect(filterModels(models, "haiku").map((m) => m.id)).toEqual(["claude-haiku-4-5"]);
    expect(filterModels(models, "routed-opus").map((m) => m.id)).toEqual(["claude-opus-4-5"]);
    expect(filterModels(models, "MAX").map((m) => m.id)).toEqual(["claude-opus-4-5"]);
    expect(filterModels(models, "nonexistent")).toEqual([]);
  });

  it("summarizes configured, effective, and overlay counts across all providers", () => {
    const catalogs = parseAllProviderCatalogs(
      {
        providers: {
          claude: {
            models: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
            additionalModels: [{ id: "c", label: "C" }],
          },
          codex: { models: [{ id: "d", label: "D" }] },
        },
      },
      undefined,
    );
    expect(summarizeCatalogCounts(catalogs)).toEqual({
      configuredCount: 3,
      effectiveCount: 4,
      overlayCount: 1,
    });
  });
});
