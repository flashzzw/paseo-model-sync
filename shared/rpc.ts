import { defineRpc, defineSubscription, type RpcOutput, type SubscriptionEvent } from "@getpaseo/plugin";
import { z } from "zod";
import { DiagnosticSchema } from "./diagnostics";
import { DiffCountsSchema, PreviewModelSchema } from "./model";
import { AUTO_SYNC_MODES, providerIdSchema, sourceFormatIdSchema } from "./settings";

export const RUNTIME_PHASES = [
  "idle",
  "waiting",
  "checking",
  "synced",
  "preview",
  "error",
  "paused",
] as const;
export type RuntimePhase = (typeof RUNTIME_PHASES)[number];

export const HOST_PLATFORMS = ["win32", "darwin", "linux", "other"] as const;
export type HostPlatform = (typeof HOST_PLATFORMS)[number];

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
  sourceFormat: sourceFormatIdSchema.optional(),
  sourceFormatOrigin: z.enum(["override", "auto", "none"]),
  sourceOrigin: z.enum(["provider", "daemon", "default", "override", "unresolved", "none"]),
  sourceDiagnostic: DiagnosticSchema.optional(),
  syncable: z.boolean(),
  defaultEnabled: z.boolean(),
  enabled: z.boolean(),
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
});
export type PreviewOkResult = z.output<typeof PreviewOkSchema>;

export const SyncOkSchema = PreviewOkSchema.extend({
  written: z.boolean(),
});
export type SyncOkResult = z.output<typeof SyncOkSchema>;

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

export const CachedProviderResultSchema = z.object({
  kind: z.enum(["preview", "sync"]),
  at: z.string(),
  result: z.union([SyncProviderResultSchema, PreviewProviderResultSchema]),
});
export type CachedProviderResult = z.output<typeof CachedProviderResultSchema>;

export const StatusSnapshotSchema = z.object({
  version: z.string(),
  platform: z.enum(HOST_PLATFORMS),
  autoSyncMode: z.enum(AUTO_SYNC_MODES),
  catalogVersion: z.number().int().nonnegative(),
  settingsError: DiagnosticSchema.optional(),
  discoveryError: DiagnosticSchema.optional(),
  formats: z.array(SourceFormatDescriptorSchema),
  providers: z.array(ProviderBindingStatusSchema),
  lastResults: z.record(providerIdSchema, CachedProviderResultSchema).optional(),
});

/** Reports live status, bound formats, and cached diff summaries. Read-only. */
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

/** Computes a read-only preview for one or all enabled syncable providers. */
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

export type StatusOutput = RpcOutput<typeof statusRpc>;
export type StatusSnapshot = SubscriptionEvent<typeof statusSubscription>;
export type PreviewOutput = RpcOutput<typeof previewRpc>;
export type SyncOutput = RpcOutput<typeof syncRpc>;
