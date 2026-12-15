import { defineRpc, defineSubscription, type RpcOutput, type SubscriptionEvent } from "@getpaseo/plugin";
import { z } from "zod";
import { DiagnosticSchema } from "./diagnostics";
import { DiffCountsSchema, PaseoModelSchema, PreviewModelSchema, ProviderModeSchema } from "./model";
import { ModelsDevModelSummarySchema, ModelsDevProviderOptionSchema } from "./models-dev";
import {
  AUTO_SYNC_MODES,
  CATALOG_STRATEGIES,
  providerIdSchema,
  sourceFormatIdSchema,
} from "./settings";

export const RUNTIME_PHASES = [
  "idle",
  "waiting",
  "checking",
  "refreshing",
  "synced",
  "refreshed",
  "preview",
  "error",
  "paused",
] as const;
export type RuntimePhase = (typeof RUNTIME_PHASES)[number];

export const HOST_PLATFORMS = ["win32", "darwin", "linux", "other"] as const;
export type HostPlatform = (typeof HOST_PLATFORMS)[number];

export const REFRESH_TRIGGERS = ["manual", "watch", "schedule", "clear-override"] as const;
export type RefreshTrigger = (typeof REFRESH_TRIGGERS)[number];

export const SourceFormatDescriptorSchema = z.object({
  id: sourceFormatIdSchema,
  extensions: z.array(z.string()),
  hasDefaultPath: z.boolean(),
  supportsOverride: z.boolean(),
  placeholderPosix: z.string(),
  placeholderWin32: z.string(),
});
export type SourceFormatDescriptor = z.output<typeof SourceFormatDescriptorSchema>;

export const RuntimeStatusSchema = z.object({
  phase: z.enum(RUNTIME_PHASES),
  sources: z.array(z.string()),
  lastCheckedAt: z.string().optional(),
  lastSyncedAt: z.string().optional(),
  lastRefreshedAt: z.string().optional(),
  nextRefreshAt: z.string().optional(),
  paseoFetchedAt: z.string().optional(),
  counts: DiffCountsSchema.optional(),
  diagnostic: DiagnosticSchema.optional(),
});
export type ProviderRuntimeStatus = z.output<typeof RuntimeStatusSchema>;

export const ProviderBindingStatusSchema = z.object({
  provider: providerIdSchema,
  label: z.string().optional(),
  baseProvider: providerIdSchema.optional(),
  builtin: z.boolean(),
  availableInPaseo: z.boolean(),
  disabledInPaseo: z.boolean(),
  order: z.number().optional(),
  strategy: z.enum(CATALOG_STRATEGIES),
  defaultStrategy: z.enum(CATALOG_STRATEGIES),
  strategyOrigin: z.enum(["override", "auto"]),
  managedByCodexDirect: z.boolean().optional(),
  sourceFormat: sourceFormatIdSchema.optional(),
  sourceFormatOrigin: z.enum(["override", "auto", "none"]),
  sourceOrigin: z.enum(["provider", "daemon", "default", "override", "unresolved", "none"]),
  sourceDiagnostic: DiagnosticSchema.optional(),
  syncable: z.boolean(),
  refreshable: z.boolean(),
  staticOverrideMasking: z.boolean(),
  staticOverrideModelsCount: z.number().int().nonnegative(),
  staticOverrideAdditionalCount: z.number().int().nonnegative(),
  refreshIntervalSec: z.number().int().nonnegative(),
  refreshIntervalOrigin: z.enum(["override", "global"]),
  watchPaths: z.array(z.string()),
  watchPathsOrigin: z.enum(["override", "default", "none"]),
  watchDiagnostic: DiagnosticSchema.optional(),
  defaultEnabled: z.boolean(),
  enabled: z.boolean(),
  modes: z.array(ProviderModeSchema).optional(),
  builtinDefaultModeId: z.string().nullable().optional(),
  runtime: RuntimeStatusSchema,
});
export type SyncProviderStatus = z.output<typeof ProviderBindingStatusSchema>;

export const PreviewOkSchema = z.object({
  status: z.literal("ok"),
  provider: providerIdSchema,
  sources: z.array(z.string()),
  /** Complete ordered catalog Paseo will hold after the sync, followed by removed entries. */
  models: z.array(PreviewModelSchema),
  counts: DiffCountsSchema,
  reordered: z.boolean().optional(),
  clearsAdditionalModels: z.boolean().optional(),
  dedupedCount: z.number().int().nonnegative().optional(),
});
export type PreviewOkResult = z.output<typeof PreviewOkSchema>;

export const SyncOkSchema = PreviewOkSchema.extend({
  written: z.boolean(),
});
export type SyncOkResult = z.output<typeof SyncOkSchema>;

export const RefreshOkSchema = z.object({
  status: z.literal("ok"),
  provider: providerIdSchema,
  models: z.array(PreviewModelSchema),
  counts: DiffCountsSchema,
  reordered: z.boolean().optional(),
  fetchedAt: z.string().optional(),
  maskedByStaticOverride: z.boolean().optional(),
  triggeredBy: z.enum(REFRESH_TRIGGERS).optional(),
});
export type RefreshOkResult = z.output<typeof RefreshOkSchema>;

export const SkippedResultSchema = z.object({
  status: z.literal("skipped"),
  provider: providerIdSchema,
  reason: DiagnosticSchema,
});
export type SkippedResult = z.output<typeof SkippedResultSchema>;

export const ErrorResultSchema = z.object({
  status: z.literal("error"),
  provider: providerIdSchema,
  error: DiagnosticSchema,
});
export type ErrorResult = z.output<typeof ErrorResultSchema>;

export const PreviewProviderResultSchema = z.discriminatedUnion("status", [
  PreviewOkSchema,
  SkippedResultSchema,
  ErrorResultSchema,
]);
export type PreviewProviderResult = z.output<typeof PreviewProviderResultSchema>;

export const SyncProviderResultSchema = z.discriminatedUnion("status", [
  SyncOkSchema,
  SkippedResultSchema,
  ErrorResultSchema,
]);
export type SyncProviderResult = z.output<typeof SyncProviderResultSchema>;

export const RefreshProviderResultSchema = z.discriminatedUnion("status", [
  RefreshOkSchema,
  SkippedResultSchema,
  ErrorResultSchema,
]);
export type RefreshProviderResult = z.output<typeof RefreshProviderResultSchema>;

export const ClearOverrideOkSchema = z.object({
  status: z.literal("ok"),
  provider: providerIdSchema,
  clearedModelsCount: z.number().int().nonnegative(),
  clearedAdditionalCount: z.number().int().nonnegative(),
  written: z.boolean(),
  refreshResult: RefreshProviderResultSchema.optional(),
});
export type ClearOverrideOkResult = z.output<typeof ClearOverrideOkSchema>;

export const ClearOverrideResultSchema = z.discriminatedUnion("status", [
  ClearOverrideOkSchema,
  SkippedResultSchema,
  ErrorResultSchema,
]);
export type ClearOverrideResult = z.output<typeof ClearOverrideResultSchema>;

export const CachedProviderResultSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("preview"),
    at: z.string(),
    result: PreviewProviderResultSchema,
  }),
  z.object({
    kind: z.literal("sync"),
    at: z.string(),
    result: SyncProviderResultSchema,
  }),
  z.object({
    kind: z.literal("refresh"),
    at: z.string(),
    result: RefreshProviderResultSchema,
  }),
]);
export type CachedProviderResult = z.output<typeof CachedProviderResultSchema>;

export const StatusSnapshotSchema = z.object({
  version: z.string(),
  platform: z.enum(HOST_PLATFORMS),
  autoSyncMode: z.enum(AUTO_SYNC_MODES),
  autoRefreshEnabled: z.boolean(),
  defaultRefreshIntervalSec: z.number().int().nonnegative(),
  catalogVersion: z.number().int().nonnegative(),
  settingsError: DiagnosticSchema.optional(),
  discoveryError: DiagnosticSchema.optional(),
  formats: z.array(SourceFormatDescriptorSchema),
  providers: z.array(ProviderBindingStatusSchema),
  lastResults: z.record(providerIdSchema, CachedProviderResultSchema).optional(),
});

/** Reports live status, strategies, bound formats, and cached diff summaries. Read-only. */
export const statusRpc = defineRpc({
  name: "model-sync.status",
  input: z.object({}),
  output: StatusSnapshotSchema,
});

/** Streams live StatusSnapshot updates whenever settings, bindings, or runtime state change. */
export const statusSubscription = defineSubscription({
  name: "model-sync.status-stream",
  input: z.object({}),
  event: StatusSnapshotSchema,
});

/** Computes a read-only preview for one or all enabled file-sync providers. */
export const previewRpc = defineRpc({
  name: "model-sync.preview",
  input: z.object({
    provider: providerIdSchema.optional(),
  }),
  output: z.object({
    results: z.array(PreviewProviderResultSchema),
  }),
});

/** Applies the replacement diff directly unless `dryRun: true` is passed by the caller. */
export const syncRpc = defineRpc({
  name: "model-sync.sync",
  input: z.object({
    provider: providerIdSchema.optional(),
    dryRun: z.boolean().optional(),
  }),
  output: z.object({
    dryRun: z.boolean(),
    results: z.array(SyncProviderResultSchema),
  }),
});

/** Triggers Paseo's dynamic discovery refresh for one or all enabled discovery-refresh providers. */
export const refreshRpc = defineRpc({
  name: "model-sync.refresh",
  input: z.object({
    provider: providerIdSchema.optional(),
  }),
  output: z.object({
    results: z.array(RefreshProviderResultSchema),
  }),
});

/** Clears static `models` and `additionalModels` overrides (leaving `command` and `env` intact) and optionally refreshes discovery. */
export const clearOverrideRpc = defineRpc({
  name: "model-sync.clear-override",
  input: z.object({
    provider: providerIdSchema,
    refresh: z.boolean().optional(),
  }),
  output: ClearOverrideResultSchema,
});

/**
 * Applies saved manual catalog edits (`customModels` / `excludedModels`, plus optional explicit
 * `removeModelIds` / `restoreModels` for non-file-sync providers) onto a provider's Paseo catalog.
 */
export const applyCatalogEditsRpc = defineRpc({
  name: "model-sync.apply-catalog-edits",
  input: z.object({
    provider: providerIdSchema,
    removeModelIds: z.array(z.string().trim().min(1)).optional(),
    restoreModels: z.array(PaseoModelSchema).optional(),
  }),
  output: SyncProviderResultSchema,
});

export const resolveCodexDirectCatalogRpc = defineRpc({
  name: "model-sync.resolve-codex-direct-catalog-v1",
  input: z.object({ models: z.array(PaseoModelSchema).max(1000) }),
  output: z.object({ models: z.array(PaseoModelSchema) }),
});

export const resolveCodexDirectCatalogV2Rpc = defineRpc({
  name: "model-sync.resolve-codex-direct-catalog-v2",
  input: z.object({ models: z.array(PaseoModelSchema).max(1000) }),
  output: z.object({
    models: z.array(PaseoModelSchema),
    reviewModelId: z.string().min(1).optional(),
  }),
});

export const ModelsDevSearchOkSchema = z.object({
  ok: z.literal(true),
  items: z.array(ModelsDevModelSummarySchema),
  providers: z.array(ModelsDevProviderOptionSchema),
  totalModels: z.number().int().nonnegative(),
  fetchedAt: z.string(),
  cached: z.boolean(),
  stale: z.boolean(),
  warning: DiagnosticSchema.optional(),
});

export const ModelsDevSearchErrorSchema = z.object({
  ok: z.literal(false),
  error: DiagnosticSchema,
});

export const ModelsDevSearchOutputSchema = z.discriminatedUnion("ok", [
  ModelsDevSearchOkSchema,
  ModelsDevSearchErrorSchema,
]);

/** Searches the daemon-cached https://models.dev/api.json catalog with server-side ranking. */
export const modelsDevSearchRpc = defineRpc({
  name: "model-sync.models-dev-search",
  input: z.object({
    query: z.string().optional(),
    provider: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    forceRefresh: z.boolean().optional(),
  }),
  output: ModelsDevSearchOutputSchema,
});

export type StatusOutput = RpcOutput<typeof statusRpc>;
export type StatusSnapshot = SubscriptionEvent<typeof statusSubscription>;
export type PreviewOutput = RpcOutput<typeof previewRpc>;
export type SyncOutput = RpcOutput<typeof syncRpc>;
export type RefreshOutput = RpcOutput<typeof refreshRpc>;
export type ClearOverrideOutput = RpcOutput<typeof clearOverrideRpc>;
export type ApplyCatalogEditsOutput = RpcOutput<typeof applyCatalogEditsRpc>;
export type ModelsDevSearchOutput = RpcOutput<typeof modelsDevSearchRpc>;
