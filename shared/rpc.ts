import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { SYNC_PROVIDERS } from "./settings";

const providerStatus = z.object({
  provider: z.enum(SYNC_PROVIDERS),
  enabled: z.boolean(),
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
