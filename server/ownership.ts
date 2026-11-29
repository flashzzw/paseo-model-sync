import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { SyncProvider, SyncTarget } from "../shared/settings";
import { ModelSyncError } from "./errors";

const OWNERSHIP_FILE = "ownership.json";
const INVALID_FILE_ERROR = "Invalid ownership file";
const INVALID_IDS_ERROR = "Invalid ownership model ids";

const OwnershipIdsSchema = z
  .array(z.string().min(1))
  .refine((ids) => new Set(ids).size === ids.length);

const OwnershipTargetsSchema = z.strictObject({
  models: OwnershipIdsSchema.optional(),
  additionalModels: OwnershipIdsSchema.optional(),
});

const OwnershipFileSchema = z.strictObject({
  version: z.literal(1),
  providers: z.strictObject({
    claude: OwnershipTargetsSchema.optional(),
    codex: OwnershipTargetsSchema.optional(),
  }),
});

type OwnershipFile = z.output<typeof OwnershipFileSchema>;

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

async function readOwnershipFile(dir: string): Promise<OwnershipFile | undefined> {
  let contents: string;
  try {
    contents = await readFile(join(dir, OWNERSHIP_FILE), "utf8");
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw new ModelSyncError(INVALID_FILE_ERROR);
  }

  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    throw new ModelSyncError(INVALID_FILE_ERROR);
  }

  const parsed = OwnershipFileSchema.safeParse(value);
  if (!parsed.success) throw new ModelSyncError(INVALID_FILE_ERROR);
  return parsed.data;
}

async function writeOwnershipFile(dir: string, file: OwnershipFile): Promise<void> {
  const destination = join(dir, OWNERSHIP_FILE);
  const temporary = join(dir, `.${OWNERSHIP_FILE}.${process.pid}.${randomUUID()}.tmp`);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  let created = false;

  try {
    await mkdir(dir, { recursive: true });
    handle = await open(temporary, "wx", 0o600);
    created = true;
    await handle.writeFile(`${JSON.stringify(file, null, 2)}\n`, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporary, destination);
  } catch {
    if (handle) await handle.close().catch(() => undefined);
    if (created) await rm(temporary, { force: true }).catch(() => undefined);
    throw new ModelSyncError("Unable to write ownership file");
  }
}

export function createOwnershipStore(dir: string) {
  return {
    async read(provider: SyncProvider, target: SyncTarget): Promise<string[] | undefined> {
      const file = await readOwnershipFile(dir);
      return file?.providers[provider]?.[target];
    },

    async write(provider: SyncProvider, target: SyncTarget, ids: string[]): Promise<void> {
      if (!OwnershipIdsSchema.safeParse(ids).success) {
        throw new ModelSyncError(INVALID_IDS_ERROR);
      }

      const file = (await readOwnershipFile(dir)) ?? {
        version: 1 as const,
        providers: {},
      };
      const providers = { ...file.providers };
      providers[provider] = {
        ...providers[provider],
        [target]: [...ids],
      };

      await writeOwnershipFile(dir, { version: 1, providers });
    },
  };
}

export type OwnershipStore = ReturnType<typeof createOwnershipStore>;
