import { defineRpc, type RpcOutput } from "@getpaseo/plugin";
import { z } from "zod";
import { DiffCountsSchema, MODEL_DIFF_FIELDS, PaseoModelSchema } from "./model";
import { providerIdSchema, SYNC_PROVIDERS } from "./settings";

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

export const runtimeStatusSchema = z.object({
  phase: z.enum(RUNTIME_PHASES),
  sources: z.array(z.string()),
  lastCheckedAt: z.string().optional(),
  lastSyncedAt: z.string().optional(),
  summary: z.string().optional(),
  counts: DiffCountsSchema.optional(),
  error: z.string().optional(),
});
export type ProviderRuntimeStatus = z.output<typeof runtimeStatusSchema>;

const providerStatusSchema = z.object({
  provider: providerIdSchema,
  kind: z.enum(SYNC_PROVIDERS),
  label: z.string().optional(),
  sourceOrigin: z.enum(["provider", "daemon", "default", "override", "unresolved"]),
  sourceError: z.string().optional(),
  disabledInPaseo: z.boolean(),
  enabled: z.boolean(),
  target: z.literal("models"),
  runtime: runtimeStatusSchema.optional(),
});

/** Reports what the plugin would act on. Read-only: it never touches config. */
export const statusRpc = defineRpc({
  name: "model-sync.status",
  input: z.object({}),
  output: z.object({
    version: z.string(),
    dryRun: z.boolean(),
    autoSync: z.boolean(),
    settingsError: z.string().optional(),
    providers: z.array(providerStatusSchema),
  }),
});

export const MODEL_CHANGE_KINDS = ["added", "changed", "unchanged", "removed"] as const;
export type ModelChangeKind = (typeof MODEL_CHANGE_KINDS)[number];

/** One model as it will appear in Paseo after the sync, or as it stands before removal. */
export const previewModelSchema = z.object({
  change: z.enum(MODEL_CHANGE_KINDS),
  model: PaseoModelSchema,
  // Present only for `changed`.
  fields: z.array(z.enum(MODEL_DIFF_FIELDS)).optional(),
});
export type PreviewModel = z.output<typeof previewModelSchema>;

const previewOkSchema = z.object({
  status: z.literal("ok"),
  provider: providerIdSchema,
  target: z.literal("models"),
  sources: z.array(z.string()),
  summary: z.string(),
  /** The complete ordered catalog Paseo will hold after the sync, followed by what it removes. */
  models: z.array(previewModelSchema),
  added: z.array(z.string()),
  removed: z.array(z.string()),
  changed: z.array(z.object({ id: z.string(), fields: z.array(z.string()) })),
  unchanged: z.array(z.string()),
  kept: z.array(z.string()),
  reordered: z.boolean().optional(),
  clearsAdditionalModels: z.boolean().optional(),
});

const skippedSchema = z.object({
  status: z.literal("skipped"),
  provider: providerIdSchema,
  reason: z.string(),
});

const errorSchema = z.object({
  status: z.literal("error"),
  provider: providerIdSchema,
  error: z.string(),
});

const providerInputSchema = z.object({
  provider: providerIdSchema.optional(),
});

/** Computes a preview only, regardless of the saved dryRun setting. */
export const previewRpc = defineRpc({
  name: "model-sync.preview",
  input: providerInputSchema,
  output: z.object({
    dryRun: z.literal(true),
    results: z.array(z.discriminatedUnion("status", [previewOkSchema, skippedSchema, errorSchema])),
  }),
});

/** Applies the full diff unless the saved dryRun setting is on. */
export const syncRpc = defineRpc({
  name: "model-sync.sync",
  input: providerInputSchema,
  output: z.object({
    dryRun: z.boolean(),
    results: z.array(z.discriminatedUnion("status", [
      previewOkSchema.extend({ written: z.boolean() }),
      skippedSchema,
      errorSchema,
    ])),
  }),
});

export type StatusOutput = RpcOutput<typeof statusRpc>;
export type SyncProviderStatus = StatusOutput["providers"][number];
export type PreviewOutput = RpcOutput<typeof previewRpc>;
export type SyncOutput = RpcOutput<typeof syncRpc>;
export type PreviewProviderResult = PreviewOutput["results"][number];
export type SyncProviderResult = SyncOutput["results"][number];
export type ModelChangeFields = z.output<typeof previewModelSchema>["fields"];
