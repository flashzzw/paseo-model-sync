import { createPaseoApi, type PaseoApi } from "@getpaseo/client";
import { createHostClient } from "@getpaseo/client/node";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { URL } from "node:url";
import { z } from "zod";
import { diagnosticError, ModelSyncError } from "./errors";
import { createWindowsPipeTransportFactory, localWindowsPipePath } from "./windows-pipe";

const PASEO_COMPAT_VERSION = "0.17.3";
const CONNECT_TIMEOUT_MS = 5000;
const CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "[::1]", "[::]"]);

const instanceSchema = z.object({
  pid: z.number().int().positive(),
  startedAt: z.string(),
  listen: z.string().min(1),
  serverId: z.string().min(1),
});

type DaemonInstance = z.output<typeof instanceSchema>;

async function readDaemonLock(lockPath: string): Promise<DaemonInstance> {
  return instanceSchema.parse(JSON.parse(await readFile(lockPath, "utf8")));
}

/** Only the daemon in this Paseo home may receive its local credential. */
export function localConnectionTarget(listen: string): string {
  if (localWindowsPipePath(listen)) return listen;
  if (listen.startsWith("unix:///")) return listen;
  if (listen.startsWith("/")) return `unix://${listen}`;
  let url: URL;
  try {
    url = new URL(`http://${listen.replace(/^tcp:\/\//, "")}`);
  } catch {
    throw diagnosticError("paseo_invalid_listen");
  }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash || !url.port) {
    throw diagnosticError("paseo_invalid_listen");
  }
  if (!LOCAL_HOSTS.has(url.hostname)) {
    throw diagnosticError("paseo_non_local_host");
  }
  const host = url.hostname === "0.0.0.0" ? "127.0.0.1" : url.hostname === "[::]" ? "[::1]" : url.hostname;
  return `${host}:${url.port}`;
}

/** A short-lived local SDK connection also works before any UI or hook has run. */
export async function withLocalPaseo<T>(
  home: string,
  work: (paseo: PaseoApi, client: ReturnType<typeof createHostClient>) => Promise<T>,
): Promise<T> {
  let client: ReturnType<typeof createHostClient> | undefined;
  try {
    const lockPath = join(home, "paseo.pid");
    const instance = await readDaemonLock(lockPath);
    const target = localConnectionTarget(instance.listen);
    const credential = (await readFile(join(home, "local-credential"), "utf8")).trim();
    if (!CREDENTIAL_PATTERN.test(credential)) throw new Error("invalid credential");
    const windowsPipePath = localWindowsPipePath(target);

    client = createHostClient(target, {
      clientId: `model-sync-${randomUUID()}`,
      clientType: "cli",
      appVersion: PASEO_COMPAT_VERSION,
      localCredential: () => credential,
      connectTimeoutMs: CONNECT_TIMEOUT_MS,
      reconnect: { enabled: false },
      suppressSendErrors: true,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      ...(windowsPipePath ? { transportFactory: createWindowsPipeTransportFactory(windowsPipePath) } : {}),
    });
    await client.connect();

    const current = await readDaemonLock(lockPath);
    if (
      current.pid !== instance.pid ||
      current.startedAt !== instance.startedAt ||
      current.listen !== instance.listen ||
      current.serverId !== instance.serverId ||
      (await client.listHosts()).self.serverId !== instance.serverId
    ) {
      throw new Error("daemon instance changed");
    }
  } catch (error) {
    await client?.close().catch(() => undefined);
    if (error instanceof ModelSyncError) throw error;
    // SDK and JSON errors may contain credentials or unrelated configuration.
    throw diagnosticError("paseo_connection_failed");
  }
  try {
    return await work(createPaseoApi(client), client);
  } finally {
    await client.close();
  }
}
