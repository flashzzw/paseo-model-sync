import { describe, expect, it } from "vitest";
import { DIAGNOSTIC_CODES, diag } from "../shared/diagnostics";
import type { StatusSnapshot, SyncProviderStatus } from "../shared/rpc";
import { modelSyncSettings } from "../shared/settings";
import {
  filterModels,
  parseAllProviderCatalogs,
  parseProviderCatalog,
  type ProviderSnapshot,
} from "../client/catalog";
import { formatDiagnostic, formatSourceFormatLabel, type TranslateFn } from "../client/diagnostics";
import {
  describeProviderOutcome,
  errorMessage,
  formatTimestamp,
  phaseTone,
  resultChangeNotices,
  summarizeOperationToast,
} from "../client/format";
import { messages } from "../client/messages";
import {
  deriveWorkspaceRoster,
  evaluateSyncConfirmation,
  filterDiffModels,
  mergeServerCachedResults,
  shouldAutoExpandSourcePanel,
  summarizePendingBatchPreview,
  validateOverridePathHint,
} from "../client/workspace-state";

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

function makeTranslator(lang: "en" | "zh-CN"): TranslateFn {
  const dict = flattenEntries(messages.resources[lang] as unknown as Record<string, unknown>);
  const map = new Map(dict);
  return (key, params) => {
    // Validate against Paseo's real defineTranslations().message() rules (throws on missing {{param}}).
    (messages.message as (k: string, p?: Record<string, string | number>) => unknown)(key, params);
    let text = map.get(key) ?? key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replaceAll(`{{${k}}}`, String(v));
      }
    }
    return text;
  };
}

function providerStatus(overrides: Partial<SyncProviderStatus>): SyncProviderStatus {
  return {
    provider: "claude",
    builtin: true,
    availableInPaseo: true,
    disabledInPaseo: false,
    syncable: true,
    sourceFormat: "claude-settings",
    sourceFormatOrigin: "auto",
    sourceOrigin: "default",
    enabled: true,
    defaultEnabled: true,
    runtime: {
      phase: "idle",
      sources: [],
    },
    ...overrides,
  };
}

describe("client translations & structured diagnostics", () => {
  it("provides complete non-empty matching key sets across en, zh, and zh-CN", () => {
    const enEntries = flattenEntries(messages.resources.en as unknown as Record<string, unknown>);
    const zhEntries = flattenEntries(messages.resources.zh as unknown as Record<string, unknown>);
    const zhCnEntries = flattenEntries(messages.resources["zh-CN"] as unknown as Record<string, unknown>);

    expect(enEntries.length).toBeGreaterThan(80);
    expect(zhEntries.map(([k]) => k)).toEqual(enEntries.map(([k]) => k));
    expect(zhCnEntries.map(([k]) => k)).toEqual(enEntries.map(([k]) => k));

    for (const [, value] of [...enEntries, ...zhEntries, ...zhCnEntries]) {
      expect(value.trim().length).toBeGreaterThan(0);
    }
  });

  it("translates every single diagnostic code cleanly in both English and Simplified Chinese", () => {
    const tEn = makeTranslator("en");
    const tZh = makeTranslator("zh-CN");

    for (const code of DIAGNOSTIC_CODES) {
      const params = {
        path: "/tmp/a.json",
        code: "EACCES",
        detail: "field: bad",
        field: "model",
        expected: "string",
        side: "source",
        format: "codex",
        provider: "claude",
        reason: "invalid",
        variable: "CLAUDE_CONFIG_DIR",
      };
      const renderedEn = formatDiagnostic(diag(code, params), tEn);
      const renderedZh = formatDiagnostic(diag(code, params), tZh);

      expect(renderedEn).not.toContain(`diagnostics.${code}`);
      expect(renderedZh).not.toContain(`diagnostics.${code}`);
      expect(renderedEn).not.toContain("{{");
      expect(renderedZh).not.toContain("{{");
      expect(renderedEn.length).toBeGreaterThan(3);
      expect(renderedZh.length).toBeGreaterThan(3);
    }

    // Missing template params must degrade gracefully instead of crashing React render.
    expect(formatDiagnostic(diag("file_read_failed"), tEn)).toBe("file_read_failed");
    expect(formatDiagnostic(diag("invalid_source_schema", { format: "codex" }), tZh)).toContain(
      "invalid_source_schema",
    );
  });

  it("localizes RPC errors whose message or structured diagnostic matches DIAGNOSTIC_CODES", () => {
    const tEn = makeTranslator("en");
    const tZh = makeTranslator("zh-CN");

    expect(errorMessage(new Error("paseo_config_read_failed"), tEn)).toBe(
      "Could not read local Paseo provider configuration.",
    );
    expect(errorMessage(new Error("paseo_config_read_failed"), tZh)).toBe(
      "无法读取本机 Paseo 的提供方配置。",
    );
    expect(
      errorMessage({ diagnostic: diag("file_missing", { path: "/tmp/x.json" }) }, tEn),
    ).toBe("Source file not found: /tmp/x.json");
    expect(errorMessage(new Error("plain error"), tEn)).toBe("plain error");
  });

  it("formats known source formats in en and zh-CN and falls back to raw ID for future adapters", () => {
    const tEn = makeTranslator("en");
    const tZh = makeTranslator("zh-CN");
    expect(formatSourceFormatLabel("opencode", tEn)).toBe("OpenCode");
    expect(formatSourceFormatLabel("paseo-models-json", tZh)).toBe("Paseo Models JSON");
    expect(formatSourceFormatLabel("future-agent-v9", tEn)).toBe("future-agent-v9");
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
  });

  it("maps runtime phases and enabled state to semantic tones", () => {
    expect(phaseTone("synced", true)).toBe("success");
    expect(phaseTone("synced", false)).toBe("muted");
    expect(phaseTone("waiting", true)).toBe("accent");
    expect(phaseTone("paused", true)).toBe("warning");
    expect(phaseTone("error", true)).toBe("danger");
    expect(phaseTone("idle", true)).toBe("muted");
  });

  it("describes cleanup and ordering change notices", () => {
    expect(resultChangeNotices({}, true)).toEqual([]);
    expect(resultChangeNotices({ reordered: true }, true)).toEqual(["reorderedPreview"]);
    expect(resultChangeNotices({ clearsAdditionalModels: true, reordered: true }, false)).toEqual([
      "cleanupApplied",
      "reorderedApplied",
    ]);
  });

  it("summarizes toasts and per-provider outcomes accurately", () => {
    const baseOk = {
      status: "ok" as const,
      provider: "claude",
      sources: [],
      models: [{ change: "unchanged" as const, model: { id: "a", label: "A" } }],
      counts: { added: 0, changed: 0, removed: 0, unchanged: 1 },
    };

    expect(
      summarizeOperationToast({ kind: "preview", data: { results: [baseOk] } }),
    ).toEqual({ variant: "info", key: "previewCompleted" });

    expect(
      summarizeOperationToast({
        kind: "sync",
        data: { dryRun: false, results: [{ ...baseOk, written: true }] },
      }),
    ).toEqual({ variant: "success", key: "syncWritten" });

    expect(
      summarizeOperationToast({
        kind: "sync",
        data: { dryRun: false, results: [{ ...baseOk, written: false }] },
      }),
    ).toEqual({ variant: "info", key: "syncUpToDate" });

    expect(
      summarizeOperationToast({
        kind: "sync",
        data: {
          dryRun: false,
          results: [{ status: "error", provider: "claude", error: diag("paseo_write_failed") }],
        },
      }),
    ).toEqual({ variant: "warning", key: "operationPartialError" });

    expect(
      describeProviderOutcome({ kind: "preview", dryRun: true, result: baseOk, updatedAt: 1 }),
    ).toEqual({ key: "outcomeUpToDate", tone: "success", isPreview: true, hasChanges: false });

    expect(
      describeProviderOutcome({
        kind: "preview",
        dryRun: true,
        result: { ...baseOk, counts: { added: 1, changed: 0, removed: 0, unchanged: 0 } },
        updatedAt: 1,
      }),
    ).toEqual({ key: "outcomePreview", tone: "accent", isPreview: true, hasChanges: true });

    expect(errorMessage(new Error("boom"))).toBe("boom");
  });
});

describe("client catalog helpers", () => {
  it("deduplicates additionalModels overlay in effectiveModels and redacts secrets from raw JSON", () => {
    const config = {
      providers: {
        claude: {
          env: { ANTHROPIC_API_KEY: "sk-secret" },
          models: [
            { id: "m1", label: "Base M1", isDefault: true },
            { id: "m2", label: "Base M2" },
          ],
          additionalModels: [
            { id: "m1", label: "Overlay M1", isDefault: true },
            { id: "extra", label: "Extra Model" },
          ],
        },
      },
    };

    const catalog = parseProviderCatalog(config, undefined, "claude");
    expect(catalog.sourceKind).toBe("configured");
    expect(catalog.primaryModels).toHaveLength(2);
    expect(catalog.additionalModels).toHaveLength(2);
    // Deduplicated effective models: 3 instead of 4!
    expect(catalog.effectiveModels.map((m) => [m.id, m.label])).toEqual([
      ["m1", "Overlay M1"],
      ["m2", "Base M2"],
      ["extra", "Extra Model"],
    ]);
    expect(catalog.rawConfigJson).not.toContain("sk-secret");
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
    expect(unsetCatalog.effectiveModels[0]?.thinkingOptions?.[1]?.isDefault).toBe(true);
    expect(filterModels(unsetCatalog.effectiveModels, "medium")).toHaveLength(1);

    // Discovered catalogs must still merge additionalModels overlays into effectiveModels.
    const discoveredWithOverlay = parseProviderCatalog(
      {
        providers: {
          codex: {
            additionalModels: [{ id: "custom-overlay", label: "Custom Overlay" }],
          },
        },
      },
      snapshot,
      "codex",
    );
    expect(discoveredWithOverlay.sourceKind).toBe("discovered");
    expect(discoveredWithOverlay.effectiveModels.map((m) => m.id)).toEqual([
      "gpt-5.3-codex",
      "custom-overlay",
    ]);
  });
});

describe("workspace-state pure projections", () => {
  it("merges synchronous settings.values into roster rows to eliminate toggle bounce and groups agents", () => {
    const snapshot: StatusSnapshot = {
      version: "0.4.0",
      platform: "linux",
      autoSyncMode: "off",
      catalogVersion: 0,
      formats: [],
      providers: [
        providerStatus({ provider: "claude", enabled: true, syncable: true }),
        providerStatus({
          provider: "copilot",
          syncable: false,
          sourceFormat: undefined,
          sourceFormatOrigin: "none",
          sourceOrigin: "none",
          enabled: false,
        }),
        providerStatus({ provider: "codex", disabledInPaseo: true, enabled: false }),
      ],
      lastResults: {},
    };

    // User just toggled claude OFF in settings.values before server status snapshot caught up.
    const values = modelSyncSettings.schema.parse({
      providers: { claude: { enabled: false } },
    });
    const catalogs = parseAllProviderCatalogs({ providers: {} }, undefined, ["claude", "copilot", "codex"]);

    const roster = deriveWorkspaceRoster(snapshot, values, catalogs, {});
    expect(roster.syncable.map((r) => r.provider)).toEqual(["claude"]);
    expect(roster.syncable[0]?.effectiveEnabled).toBe(false);
    expect(roster.catalogOnly.map((r) => r.provider)).toEqual(["copilot"]);
    expect(roster.disabledInPaseo.map((r) => r.provider)).toEqual(["codex"]);
    expect(roster.activeSyncableIds).toEqual([]);
  });

  it("applies lightweight sync confirmation policy for unpreviewed, removing, or clearing syncs", () => {
    expect(evaluateSyncConfirmation(["claude"], {})).toMatchObject({
      required: true,
      reason: "unpreviewed",
    });

    const additivePreview = {
      claude: {
        kind: "preview" as const,
        dryRun: true,
        updatedAt: 100,
        result: {
          status: "ok" as const,
          provider: "claude",
          sources: [],
          models: [{ change: "added" as const, model: { id: "m1", label: "M1" } }],
          counts: { added: 1, changed: 0, removed: 0, unchanged: 0 },
        },
      },
    };
    expect(evaluateSyncConfirmation(["claude"], additivePreview)).toEqual({ required: false });

    const removingPreview = {
      claude: {
        kind: "preview" as const,
        dryRun: true,
        updatedAt: 100,
        result: {
          status: "ok" as const,
          provider: "claude",
          sources: [],
          models: [{ change: "removed" as const, model: { id: "m1", label: "M1" } }],
          counts: { added: 0, changed: 0, removed: 1, unchanged: 0 },
        },
      },
    };
    expect(evaluateSyncConfirmation(["claude"], removingPreview)).toMatchObject({
      required: true,
      reason: "destructive",
      removed: 1,
      emptiesCatalog: true,
    });

    // Historical completed sync results must be treated as unpreviewed, never reusing past removal counts.
    const historicalSyncWithZeroRemovals = {
      claude: {
        kind: "sync" as const,
        dryRun: false,
        updatedAt: 200,
        result: {
          status: "ok" as const,
          provider: "claude",
          written: true,
          sources: [],
          models: [{ change: "added" as const, model: { id: "m1", label: "M1" } }],
          counts: { added: 1, changed: 0, removed: 0, unchanged: 0 },
        },
      },
    };
    expect(evaluateSyncConfirmation(["claude"], historicalSyncWithZeroRemovals)).toMatchObject({
      required: true,
      reason: "unpreviewed",
      removed: 0,
    });

    const historicalSyncWithRemovals = {
      claude: {
        kind: "sync" as const,
        dryRun: false,
        updatedAt: 200,
        result: {
          status: "ok" as const,
          provider: "claude",
          written: true,
          sources: [],
          models: [{ change: "removed" as const, model: { id: "m1", label: "M1" } }],
          counts: { added: 0, changed: 0, removed: 2, unchanged: 0 },
        },
      },
    };
    expect(evaluateSyncConfirmation(["claude"], historicalSyncWithRemovals)).toMatchObject({
      required: true,
      reason: "unpreviewed",
      removed: 0,
    });
  });

  it("summarizes pending batch previews and hydrates only newer server cached results", () => {
    const serverTime = "2026-12-05T10:00:00.000Z";
    const serverMs = Date.parse(serverTime);
    const serverResults = {
      claude: {
        kind: "preview" as const,
        at: serverTime,
        result: {
          status: "ok" as const,
          provider: "claude",
          sources: [],
          models: [{ change: "added" as const, model: { id: "m1", label: "M1" } }],
          counts: { added: 2, changed: 1, removed: 0, unchanged: 3 },
        },
      },
    };

    const hydrated = mergeServerCachedResults({}, serverResults);
    expect(hydrated.claude?.updatedAt).toBe(serverMs);

    // Older server snapshot does not overwrite newer local result.
    const unchanged = mergeServerCachedResults(
      { claude: { ...hydrated.claude!, updatedAt: serverMs + 5000 } },
      serverResults,
    );
    expect(unchanged.claude?.updatedAt).toBe(serverMs + 5000);

    expect(summarizePendingBatchPreview(["claude"], hydrated)).toEqual({
      providers: ["claude"],
      added: 2,
      changed: 1,
      removed: 0,
    });
  });

  it("validates override paths from server SourceFormatDescriptor across Linux and Windows", () => {
    const ompDesc = {
      id: "omp",
      extensions: [".yml", ".yaml", ".json"],
      hasDefaultPath: true,
      supportsOverride: true,
      placeholderPosix: "/home/user/.omp/agent/models.yml",
      placeholderWin32: "C:\\Users\\user\\.omp\\agent\\models.yml",
    };

    expect(validateOverridePathHint("relative/models.yml", ompDesc, "linux")).toMatchObject({
      issue: "absolute",
    });
    expect(validateOverridePathHint("/tmp/models.toml", ompDesc, "linux")).toMatchObject({
      issue: "format",
    });
    expect(validateOverridePathHint("~/models.yml", ompDesc, "linux")).toEqual({
      sourcePath: "~/models.yml",
    });
    expect(validateOverridePathHint("C:\\Users\\me\\models.yaml", ompDesc, "win32")).toEqual({
      sourcePath: "C:\\Users\\me\\models.yaml",
    });

    const paseoJsonDesc = {
      id: "paseo-models-json",
      extensions: [".json", ".jsonc"],
      hasDefaultPath: false,
      supportsOverride: true,
      placeholderPosix: "/path/to/models.json",
      placeholderWin32: "C:\\path\\to\\models.json",
    };
    expect(validateOverridePathHint("   ", paseoJsonDesc, "linux")).toEqual({
      issue: "required",
    });
  });

  it("filters diff models and decides auto-expansion for Source Status Bar", () => {
    const models = [
      { change: "added" as const, model: { id: "m1", label: "Alpha" } },
      { change: "unchanged" as const, model: { id: "m2", label: "Beta" } },
    ];
    expect(filterDiffModels(models, "", "all", false).map((m) => m.model.id)).toEqual(["m1"]);
    expect(filterDiffModels(models, "", "all", true).map((m) => m.model.id)).toEqual(["m1", "m2"]);
    expect(filterDiffModels(models, "beta", "all", false).map((m) => m.model.id)).toEqual(["m2"]);
    expect(filterDiffModels(models, "", "unchanged", false).map((m) => m.model.id)).toEqual(["m2"]);

    expect(shouldAutoExpandSourcePanel(providerStatus({ sourceOrigin: "unresolved" }))).toBe(true);
    expect(shouldAutoExpandSourcePanel(providerStatus({ syncable: false }))).toBe(true);
    expect(shouldAutoExpandSourcePanel(providerStatus({ sourceOrigin: "default", syncable: true }))).toBe(false);
  });
});
