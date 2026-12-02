import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterEach, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import {
  createWindowsPipeTransportFactory,
  localWindowsPipePath,
} from "../server/windows-pipe";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

it("recognizes only local Windows named pipes", () => {
  const pipe = String.raw`\\.\pipe\paseo-fixture`;
  expect(localWindowsPipePath(pipe)).toBe(pipe);
  expect(localWindowsPipePath(`pipe://${pipe}`)).toBe(pipe);
  expect(localWindowsPipePath("pipe://remote.example/paseo")).toBeUndefined();
  expect(localWindowsPipePath("127.0.0.1:6768")).toBeUndefined();
});

it.skipIf(process.platform !== "win32")("exchanges WebSocket frames over a Windows named pipe", async () => {
  const pipe = String.raw`\\.\pipe\model-sync-${randomUUID()}`;
  const server = createServer();
  const webSocketServer = new WebSocketServer({ server });
  let resolveHandshake: (request: IncomingMessage, protocol: string) => void;
  const handshake = new Promise<{ request: IncomingMessage; protocol: string }>((resolve) => {
    resolveHandshake = (request, protocol) => resolve({ request, protocol });
  });

  webSocketServer.on("connection", (socket, request) => {
    resolveHandshake(request, socket.protocol);
    socket.once("message", (data) => {
      socket.send(`echo:${data.toString()}`);
    });
  });
  await listen(server, pipe);
  cleanup.push(async () => {
    await closeWebSocketServer(webSocketServer);
    await closeServer(server);
  });

  const transport = createWindowsPipeTransportFactory(pipe)({
    url: "ws://ignored/ws",
    headers: { Authorization: "Bearer fixture" },
    protocols: ["paseo.fixture"],
  });
  cleanup.push(async () => {
    transport.close(1000, "fixture complete");
  });

  const opened = new Promise<void>((resolve, reject) => {
    transport.onOpen(resolve);
    transport.onError(reject);
  });
  const message = new Promise<string>((resolve, reject) => {
    transport.onMessage((data) => resolve(String(data)));
    transport.onError(reject);
  });

  await opened;
  const connected = await handshake;
  expect(connected.request.headers.authorization).toBe("Bearer fixture");
  expect(connected.request.headers["sec-websocket-protocol"]).toBe("paseo.fixture");
  expect(connected.protocol).toBe("paseo.fixture");

  await transport.send("pipe-request");
  await expect(message).resolves.toBe("echo:pipe-request");
}, 10_000);

function listen(server: Server, pipe: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(pipe, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function closeWebSocketServer(server: WebSocketServer): Promise<void> {
  return new Promise((resolve, reject) => {
    for (const client of server.clients) client.terminate();
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
