import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { SYNC_PROVIDERS, SYNC_TARGETS } from "./settings";

const providerStatus = z.object({
  provider: z.enum(SYNC_PROVIDERS),
  enabled: z.boolean(),
  target: z.enum(SYNC_TARGETS),
});

/** Reports what the plugin would act on. Read-only: it never touches config. */
export const statusRpc = defineRpc({
  name: "model-sync.status",
  input: z.object({}),
  output: z.object({
    version: z.string(),
    dryRun: z.boolean(),
    autoSync: z.boolean(),
    providers: z.array(providerStatus),
  }),
});

/** Computes a preview only, regardless of the saved dryRun setting. */
export const previewRpc = defineRpc({
  name: "model-sync.preview",
  input: z.object({ provider: z.enum(SYNC_PROVIDERS).optional() }),
  output: z.object({
    dryRun: z.literal(true),
    results: z.array(z.discriminatedUnion("status", [
      z.object({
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
      }),
      z.object({
        status: z.literal("skipped"),
        provider: z.enum(SYNC_PROVIDERS),
        reason: z.string(),
      }),
      z.object({
        status: z.literal("error"),
        provider: z.enum(SYNC_PROVIDERS),
        error: z.string(),
      }),
    ])),
  }),
});
