import { createPaseoApi, type PaseoApi } from "@getpaseo/client";
import { createHostClient } from "@getpaseo/client/node";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { URL } from "node:url";
import { z } from "zod";
import { ModelSyncError } from "./errors";

const instanceSchema = z.object({
  pid: z.number().int().positive(),
  startedAt: z.string(),
  listen: z.string().min(1),
  serverId: z.string().min(1),
});

/** Only the daemon in this Paseo home may receive its local credential. */
export function localConnectionTarget(listen: string): string {
  if (listen.startsWith("\\\\.\\pipe\\")) return listen;
  if (listen.startsWith("unix:///")) return listen;
  if (listen.startsWith("pipe://\\\\.\\pipe\\")) return listen;
  if (listen.startsWith("/")) return `unix://${listen}`;
  const url = new URL(`http://${listen.replace(/^tcp:\/\//, "")}`);
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash || !url.port) {
    throw new ModelSyncError("本机 daemon 监听地址无效");
  }
  const hosts = ["localhost", "127.0.0.1", "0.0.0.0", "[::1]", "[::]"];
  if (!hosts.includes(url.hostname)) throw new ModelSyncError("自动同步只连接本机 daemon");
  const host = url.hostname === "0.0.0.0" ? "127.0.0.1" : url.hostname === "[::]" ? "[::1]" : url.hostname;
  return `${host}:${url.port}`;
}

/** A short-lived local SDK connection also works before any UI or hook has run. */
export async function withLocalPaseo<T>(home: string, work: (paseo: PaseoApi) => Promise<T>): Promise<T> {
  let client: ReturnType<typeof createHostClient> | undefined;
  try {
    const lockPath = join(home, "paseo.pid");
    const instance = instanceSchema.parse(JSON.parse(await readFile(lockPath, "utf8")));
    const target = localConnectionTarget(instance.listen);
    const credential = (await readFile(join(home, "local-credential"), "utf8")).trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(credential)) throw new Error("invalid credential");
    client = createHostClient(target, {
      clientId: `model-sync-${randomUUID()}`,
      clientType: "cli",
      appVersion: "0.17.3",
      localCredential: () => credential,
      connectTimeoutMs: 5000,
      reconnect: { enabled: false },
      suppressSendErrors: true,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    });
    await client.connect();
    const current = instanceSchema.parse(JSON.parse(await readFile(lockPath, "utf8")));
    if (current.pid !== instance.pid || current.startedAt !== instance.startedAt ||
      current.listen !== instance.listen || current.serverId !== instance.serverId ||
      (await client.listHosts()).self.serverId !== instance.serverId) {
      throw new Error("daemon instance changed");
    }
  } catch {
    await client?.close().catch(() => undefined);
    // SDK and JSON errors may contain credentials or unrelated configuration.
    throw new ModelSyncError("无法连接本机 Paseo，稍后会重试；请检查 daemon 是否运行");
  }
  try {
    return await work(createPaseoApi(client));
  } finally {
    await client.close();
  }
}
