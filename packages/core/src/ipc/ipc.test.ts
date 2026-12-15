import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DaemonEvent, ServiceCommandRequest, ServiceCommandResult } from "@remoterelay/shared";
import {
  ServiceIpcClient,
  ServiceIpcServer,
  encodeIpcMessage,
  parseIpcLine,
  resolveServiceIpcEndpoint,
} from "./index.js";

let tmp: string;
let endpoint: string;
let server: ServiceIpcServer | null = null;
const clients: ServiceIpcClient[] = [];
const sockets: net.Socket[] = [];

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "rr-ipc-"));
  endpoint =
    process.platform === "win32" ? `\\\\.\\pipe\\remoterelay-test-${randomUUID()}` : path.join(tmp, `rr-${randomUUID()}.sock`);
});
afterEach(async () => {
  for (const s of sockets.splice(0)) s.destroy();
  for (const c of clients.splice(0)) await c.close();
  await server?.stop();
  server = null;
  await fs.rm(tmp, { recursive: true, force: true });
});

const request = (name = "test.cmd"): ServiceCommandRequest => ({
  commandId: `c-${randomUUID()}`,
  commandName: name,
  args: { a: 1 },
  origin: "test",
  requestedAt: new Date().toISOString(),
});
const okResult = (r: ServiceCommandRequest, route: ServiceCommandResult["route"] = "service"): ServiceCommandResult => ({
  commandId: r.commandId,
  commandName: r.commandName,
  ok: true,
  route,
  status: "SUCCEEDED",
  errorCode: null,
  errorMessage: null,
  execution: null,
  data: { echoed: r.args },
  snapshot: null,
  rtcSession: null,
  powerState: null,
});
const event = (): DaemonEvent => ({
  id: "e1",
  timestamp: new Date().toISOString(),
  level: "info",
  type: "TEST_EVENT",
  message: "hi",
  meta: {},
});

async function startServer(
  onCommand: (r: ServiceCommandRequest) => Promise<ServiceCommandResult> = async (r) => okResult(r),
): Promise<ServiceIpcServer> {
  server = new ServiceIpcServer({ endpoint, serviceVersion: "9.9.9", capabilities: ["a"], onCommand });
  await server.start();
  return server;
}
function newClient(role: "user_app" | "cli", extra: Partial<ConstructorParameters<typeof ServiceIpcClient>[0]> = {}) {
  const c = new ServiceIpcClient({
    endpoint,
    agentId: `agent-${randomUUID()}`,
    role,
    appVersion: "1.0.0",
    reconnectMs: 50,
    ...extra,
  });
  clients.push(c);
  return c;
}
/** Raw socket helper reading line-delimited JSON. */
async function rawSocket(): Promise<{ write: (s: string) => void; next: () => Promise<Record<string, unknown>> }> {
  const socket = net.connect(endpoint);
  sockets.push(socket);
  await new Promise<void>((res, rej) => {
    socket.once("connect", () => res());
    socket.once("error", rej);
  });
  let buffer = "";
  const queue: Array<Record<string, unknown>> = [];
  const waiters: Array<(m: Record<string, unknown>) => void> = [];
  socket.on("data", (d) => {
    buffer += d.toString("utf8");
    let idx = buffer.indexOf("\n");
    while (idx >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      const msg = JSON.parse(line) as Record<string, unknown>;
      const w = waiters.shift();
      if (w) w(msg);
      else queue.push(msg);
      idx = buffer.indexOf("\n");
    }
  });
  return {
    write: (s) => socket.write(s),
    next: () => {
      const q = queue.shift();
      return q ? Promise.resolve(q) : new Promise((res) => waiters.push(res));
    },
  };
}
const waitFor = async (cond: () => boolean, ms = 3000): Promise<void> => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("waitFor timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("endpoint + codec", () => {
  it("resolves endpoints", () => {
    expect(resolveServiceIpcEndpoint("win32")).toBe("\\\\.\\pipe\\remoterelay.service.v1");
    expect(resolveServiceIpcEndpoint("linux")).toBe("/run/remoterelay/service.sock");
    expect(resolveServiceIpcEndpoint("darwin")).toBe("/var/run/remoterelay/service.sock");
    expect(resolveServiceIpcEndpoint("win32", { REMOTERELAY_SERVICE_IPC_ENDPOINT: "/tmp/x.sock" })).toBe("/tmp/x.sock");
  });
  it("encodes and parses lines", () => {
    const line = encodeIpcMessage({ ipcVersion: 1, type: "event", payload: event() });
    expect(line.endsWith("\n")).toBe(true);
    const parsed = parseIpcLine(line.trim());
    expect(parsed.ok).toBe(true);
    const bad = parseIpcLine("{nope");
    expect(bad.ok === false && bad.error.payload.errorCode).toBe("invalid_json");
    const ver = parseIpcLine(JSON.stringify({ ipcVersion: 2, type: "hello" }));
    expect(ver.ok === false && ver.error.payload.errorCode).toBe("unsupported_version");
    const schema = parseIpcLine(JSON.stringify({ ipcVersion: 1, type: "hello", payload: {} }));
    expect(schema.ok === false && schema.error.payload.errorCode).toBe("invalid_message");
  });
});

describe("ServiceIpcServer / Client", () => {
  it("does hello/hello.ack and tracks connections", async () => {
    const srv = await startServer();
    const changes: number[] = [];
    srv.onConnectionChange((c) => changes.push(c.length));
    const raw = await rawSocket();
    raw.write(
      encodeIpcMessage({
        ipcVersion: 1,
        type: "hello",
        payload: { agentId: "a1", role: "cli", pid: 1, platform: "x", appVersion: "1", sessionUser: null },
      }),
    );
    const ack = await raw.next();
    expect(ack["type"]).toBe("hello.ack");
    expect(ack["payload"]).toMatchObject({ transportId: expect.stringMatching(/^transport-\d+$/), serviceVersion: "9.9.9" });
    expect(changes).toEqual([1]);
    expect(srv.hasUserApp()).toBe(false);
  });

  it("round trips a command with connection info", async () => {
    let seen: { agentId: string | null; role: string | null } | null = null;
    server = new ServiceIpcServer({
      endpoint,
      serviceVersion: "1",
      capabilities: [],
      onCommand: async (r, conn) => {
        seen = { agentId: conn.agentId, role: conn.role };
        return okResult(r);
      },
    });
    await server.start();
    const client = newClient("cli", { agentId: "cli-1" });
    await client.connect();
    expect(client.connected).toBe(true);
    const req = request();
    const result = await client.sendCommand(req);
    expect(result).toMatchObject({ ok: true, commandId: req.commandId });
    expect(seen).toEqual({ agentId: "cli-1", role: "cli" });
  });

  it("proxies to the newest user_app and handles no-user-app", async () => {
    const srv = await startServer();
    const req = request("source.selection.set");
    expect(srv.hasUserApp()).toBe(false);
    expect(await srv.requestUserApp(req)).toMatchObject({ ok: false, errorCode: "USER_SESSION_UNAVAILABLE", route: "service_proxy_user_app" });

    const old = newClient("user_app", { onProxyRequest: async (r) => ({ ...okResult(r, "service_proxy_user_app"), data: { who: "old" } }) });
    await old.connect();
    const fresh = newClient("user_app", { onProxyRequest: async (r) => ({ ...okResult(r, "service_proxy_user_app"), data: { who: "new" } }) });
    await fresh.connect();
    expect(srv.hasUserApp()).toBe(true);
    const res = await srv.requestUserApp(req);
    expect(res.ok).toBe(true);
    expect(res.data).toEqual({ who: "new" });
  });

  it("user_app without handler answers NOT_IMPLEMENTED; handler throw gives failure", async () => {
    const srv = await startServer();
    const noHandler = newClient("user_app");
    await noHandler.connect();
    expect(await srv.requestUserApp(request())).toMatchObject({ ok: false, errorCode: "NOT_IMPLEMENTED" });
    await noHandler.close();
    await waitFor(() => !srv.hasUserApp());
    const thrower = newClient("user_app", {
      onProxyRequest: async () => {
        throw new Error("boom");
      },
    });
    await thrower.connect();
    expect(await srv.requestUserApp(request())).toMatchObject({ ok: false, errorCode: "INTERNAL_ERROR" });
  });

  it("requestUserApp times out", async () => {
    const srv = await startServer();
    const slow = newClient("user_app", { onProxyRequest: () => new Promise(() => undefined) });
    await slow.connect();
    expect(await srv.requestUserApp(request(), 80)).toMatchObject({ ok: false, errorCode: "TIMEOUT" });
  });

  it("answers invalid json / schema / version errors and keeps the connection", async () => {
    await startServer();
    const raw = await rawSocket();
    raw.write("{broken\n");
    expect((await raw.next())["payload"]).toMatchObject({ errorCode: "invalid_json" });
    raw.write(`${JSON.stringify({ ipcVersion: 1, type: "nope" })}\n`);
    expect((await raw.next())["payload"]).toMatchObject({ errorCode: "invalid_message" });
    raw.write(`${JSON.stringify({ ipcVersion: 2, type: "hello" })}\n`);
    expect((await raw.next())["payload"]).toMatchObject({ errorCode: "unsupported_version" });
    raw.write(
      encodeIpcMessage({
        ipcVersion: 1,
        type: "hello",
        payload: { agentId: "a", role: "test", pid: 1, platform: "x", appVersion: "1", sessionUser: null },
      }),
    );
    expect((await raw.next())["type"]).toBe("hello.ack");
  });

  it("returns internal_error when the handler throws, connection stays usable", async () => {
    let first = true;
    await startServer(async (r) => {
      if (first) {
        first = false;
        throw new Error("nope");
      }
      return okResult(r);
    });
    const raw = await rawSocket();
    const send = (r: ServiceCommandRequest, id: string) =>
      raw.write(encodeIpcMessage({ ipcVersion: 1, type: "service.command", requestId: id, payload: r }));
    send(request(), "r1");
    const err = await raw.next();
    expect(err).toMatchObject({ type: "error", requestId: "r1", payload: { errorCode: "internal_error" } });
    send(request(), "r2");
    expect(await raw.next()).toMatchObject({ type: "service.command.result", requestId: "r2" });
  });

  it("broadcasts events to hello'd clients", async () => {
    const srv = await startServer();
    const a = newClient("cli");
    const b = newClient("user_app");
    await a.connect();
    await b.connect();
    const got: string[] = [];
    a.onEvent((e) => got.push(`a:${e.id}`));
    b.onEvent((e) => got.push(`b:${e.id}`));
    srv.broadcastEvent(event());
    await waitFor(() => got.length === 2);
    expect(got.sort()).toEqual(["a:e1", "b:e1"]);
  });

  it("client sendCommand times out and reports when disconnected", async () => {
    await startServer(() => new Promise(() => undefined));
    const client = newClient("cli");
    await client.connect();
    expect(await client.sendCommand(request(), 80)).toMatchObject({ ok: false, errorCode: "TIMEOUT" });
    await client.close();
    expect(await client.sendCommand(request())).toMatchObject({ ok: false, errorCode: "SERVICE_UNAVAILABLE" });
  });

  it("first connect rejects without retry", async () => {
    const client = newClient("cli");
    await expect(client.connect()).rejects.toThrow();
    expect(client.connected).toBe(false);
  });

  it("auto-reconnects after the server restarts", async () => {
    const srv = await startServer();
    const client = newClient("cli");
    const states: string[] = [];
    client.onStateChange((s) => states.push(s));
    await client.connect();
    await srv.stop();
    await waitFor(() => !client.connected);
    server = new ServiceIpcServer({ endpoint, serviceVersion: "2", capabilities: [], onCommand: async (r) => okResult(r) });
    await server.start();
    await waitFor(() => client.connected, 5000);
    expect(states).toContain("disconnected");
    expect((await client.sendCommand(request())).ok).toBe(true);
  });
});
