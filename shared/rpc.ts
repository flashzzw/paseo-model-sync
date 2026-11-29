import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { SYNC_PROVIDERS, SYNC_TARGETS } from "./settings";

export const runtimeStatusSchema = z.object({
  phase: z.enum(["idle", "waiting", "checking", "synced", "preview", "error", "paused"]),
  sources: z.array(z.string()),
  lastCheckedAt: z.string().optional(),
  lastSyncedAt: z.string().optional(),
  summary: z.string().optional(),
  error: z.string().optional(),
});
export type ProviderRuntimeStatus = z.output<typeof runtimeStatusSchema>;

const providerStatus = z.object({
  provider: z.enum(SYNC_PROVIDERS),
  enabled: z.boolean(),
  target: z.enum(SYNC_TARGETS),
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
    providers: z.array(providerStatus),
  }),
});

const previewOk = z.object({
  status: z.literal("ok"),
  provider: z.enum(SYNC_PROVIDERS),
  target: z.enum(SYNC_TARGETS),
  sources: z.array(z.string()),
  summary: z.string(),
  added: z.array(z.string()),
  removed: z.array(z.string()),
  changed: z.array(z.object({ id: z.string(), fields: z.array(z.string()) })),
  unchanged: z.array(z.string()),
  kept: z.array(z.string()),
});
const skipped = z.object({
  status: z.literal("skipped"),
  provider: z.enum(SYNC_PROVIDERS),
  reason: z.string(),
});
const error = z.object({
  status: z.literal("error"),
  provider: z.enum(SYNC_PROVIDERS),
  error: z.string(),
});
const providerInput = z.object({ provider: z.enum(SYNC_PROVIDERS).optional() });

/** Computes a preview only, regardless of the saved dryRun setting. */
export const previewRpc = defineRpc({
  name: "model-sync.preview",
  input: providerInput,
  output: z.object({
    dryRun: z.literal(true),
    results: z.array(z.discriminatedUnion("status", [previewOk, skipped, error])),
  }),
});

/** Applies the full diff unless the saved dryRun setting is on. */
export const syncRpc = defineRpc({
  name: "model-sync.sync",
  input: providerInput,
  output: z.object({
    dryRun: z.boolean(),
    results: z.array(z.discriminatedUnion("status", [
      previewOk.extend({ written: z.boolean() }),
      skipped,
      error,
    ])),
  }),
});
