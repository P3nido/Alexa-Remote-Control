import net from "node:net";
import readline from "node:readline";
import { afterEach, describe, expect, it } from "vitest";
import { ServiceIpcClient } from "@remoterelay/core";
import {
  IpcMessageSchema,
  ServiceStateSnapshotSchema,
  type IpcMessage,
  type ServiceCommandRequest,
} from "@remoterelay/shared";
import {
  bringOnline,
  createE2e,
  makeServiceResult,
  sendAlexa,
  serviceRequest,
  waitFor,
  type E2eContext,
} from "./helpers.js";

let ctx: E2eContext | null = null;
let client: ServiceIpcClient | null = null;
afterEach(async () => {
  await client?.close();
  client = null;
  await ctx?.close();
  ctx = null;
});

function endpoint(c: E2eContext): string {
  if (c.ipcEndpoint === null) {
    throw new Error("ipc disabled");
  }
  return c.ipcEndpoint;
}

async function connectUserApp(
  c: E2eContext,
  seen: ServiceCommandRequest[] = [],
): Promise<ServiceIpcClient> {
  const ipc = new ServiceIpcClient({
    endpoint: endpoint(c),
    agentId: "e2e-user-app",
    role: "user_app",
    appVersion: "0.0.0-e2e",
    onProxyRequest: async (req) => {
      seen.push(req);
      return makeServiceResult(req);
    },
  });
  await ipc.connect();
  await waitFor(() => c.host.getState().userAppConnected);
  return ipc;
}

describe("MQTT -> service -> IPC user app", () => {
  it("source.select reaches the user app over the pipe and is acked SUCCEEDED; disconnect -> USER_SESSION_UNAVAILABLE", async () => {
    ctx = await createE2e({ ipc: true });
    await bringOnline(ctx);
    const seen: ServiceCommandRequest[] = [];
    client = await connectUserApp(ctx, seen);

    const ack = await sendAlexa(ctx, { action: "source.select", sourceId: 3 });
    expect(ack.status).toBe("SUCCEEDED");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ commandName: "source.selection.set", args: { sourceId: 3 }, origin: "alexa_mqtt" });

    await client.close();
    client = null;
    await waitFor(() => !ctx!.host.getState().userAppConnected);
    const after = await sendAlexa(ctx, { action: "source.select", sourceId: 3 });
    expect(after.status).toBe("FAILED");
    expect(after.errorCode).toBe("USER_SESSION_UNAVAILABLE");
  });

  it("a user app that reconnects is used again", async () => {
    ctx = await createE2e({ ipc: true });
    await bringOnline(ctx);
    client = await connectUserApp(ctx);
    await client.close();
    await waitFor(() => !ctx!.host.getState().userAppConnected);
    client = await connectUserApp(ctx);
    expect((await sendAlexa(ctx, { action: "source.select", sourceId: 1 })).status).toBe("SUCCEEDED");
  });

  it("camera snapshots from the user app land in the ack", async () => {
    ctx = await createE2e({ ipc: true });
    await bringOnline(ctx);
    client = new ServiceIpcClient({
      endpoint: endpoint(ctx),
      agentId: "e2e-camera-app",
      role: "user_app",
      appVersion: "0.0.0-e2e",
      onProxyRequest: async (req) =>
        makeServiceResult(req, {
          snapshot: {
            cameraId: "computer_webcam",
            mimeType: "image/jpeg",
            encoding: "base64",
            imageBase64: "AAAA",
            byteLength: 3,
            capturedAt: new Date().toISOString(),
          },
        }),
    });
    await client.connect();
    await waitFor(() => ctx!.host.getState().userAppConnected);
    const ack = await sendAlexa(ctx, { action: "camera.snapshot", payload: { cameraId: "computer_webcam" } });
    expect(ack.status).toBe("SUCCEEDED");
    expect(ack.snapshot?.imageBase64).toBe("AAAA");
  });
});

describe("IPC routing (service / user-app proxy / control plane / unsupported)", () => {
  it("routes every class of command correctly via the service IPC", async () => {
    ctx = await createE2e({ ipc: true });
    await ctx.host.start();
    await ctx.host.syncAuth(ctx.sync);
    const seen: ServiceCommandRequest[] = [];
    const userApp = await connectUserApp(ctx, seen);
    client = new ServiceIpcClient({ endpoint: endpoint(ctx), agentId: "e2e-cli", role: "cli", appVersion: "0.0.0-e2e" });
    await client.connect();
    const send = (name: string, args: ServiceCommandRequest["args"] = {}) =>
      client!.sendCommand({ ...serviceRequest(name, args), origin: "service_ipc" });

    // service-owned: power runs in the service, dry-run
    const power = await send("power.off");
    expect(power).toMatchObject({ route: "service", status: "SUCCEEDED" });
    expect(power.execution?.status).toBe("dry_run");
    expect(ctx.powerRunner.calls).toHaveLength(0);
    expect((await send("media.capture.devices.list")).route).toBe("service");

    // user-app proxy: explicit list entries and prefixes
    for (const name of ["source.selection.get", "meeting.presence.get", "ui.browser.navigate", "source.whatever", "ui.custom.thing", "mcp.screenshot"]) {
      const result = await send(name);
      expect(result.route, name).toBe("service_proxy_user_app");
      expect(result.status, name).toBe("SUCCEEDED");
    }
    expect(seen.map((r) => r.commandName)).toEqual([
      "source.selection.get",
      "meeting.presence.get",
      "ui.browser.navigate",
      "source.whatever",
      "ui.custom.thing",
      "mcp.screenshot",
    ]);

    // control plane stays in the service
    const state = await send("service.state.get");
    expect(state.route).toBe("control_plane");
    expect(ServiceStateSnapshotSchema.parse(state.data)).toMatchObject({ powerDryRun: true, userAppConnected: true, signedIn: true });
    expect((await send("config.get")).route).toBe("control_plane");

    // unsupported: power on must come from another device
    const on = await send("power.on");
    expect(on).toMatchObject({ route: "unsupported", status: "UNSUPPORTED", errorCode: "POWER_ON_REQUIRES_EXTERNAL_SENDER" });
    expect(await send("power.wake")).toMatchObject({ status: "UNSUPPORTED", errorCode: "POWER_ON_REQUIRES_EXTERNAL_SENDER" });
    expect(await send("wol.send")).toMatchObject({ status: "UNSUPPORTED", errorCode: "POWER_ON_REQUIRES_EXTERNAL_SENDER" });
    expect(await send("totally.unknown")).toMatchObject({ route: "unsupported", status: "UNSUPPORTED", errorCode: "UNKNOWN_COMMAND" });
    expect(seen).toHaveLength(6);
    await userApp.close();
  });

  it("without a user app, proxied commands fail USER_SESSION_UNAVAILABLE but service/control commands still work", async () => {
    ctx = await createE2e({ ipc: true });
    await ctx.host.start();
    await ctx.host.syncAuth(ctx.sync);
    expect(await ctx.host.executeCommand(serviceRequest("source.selection.get"))).toMatchObject({
      route: "service_proxy_user_app",
      status: "FAILED",
      errorCode: "USER_SESSION_UNAVAILABLE",
    });
    expect((await ctx.host.executeCommand(serviceRequest("power.off"))).status).toBe("SUCCEEDED");
    expect((await ctx.host.executeCommand(serviceRequest("service.state.get"))).route).toBe("control_plane");
  });

  it("invalid args are rejected before routing out (INVALID_ARGS)", async () => {
    ctx = await createE2e({ ipc: true });
    await ctx.host.start();
    await ctx.host.syncAuth(ctx.sync);
    await connectUserApp(ctx).then((c) => (client = c));
    const bad = await ctx.host.executeCommand(serviceRequest("source.selection.set", { sourceId: -1 }));
    expect(bad).toMatchObject({ status: "INVALID", errorCode: "INVALID_ARGS" });
  });
});

/** Raw line-JSON conversation over the pipe/socket. */
class RawIpc {
  private readonly socket: net.Socket;
  private readonly lines: string[] = [];
  private waiters: Array<() => void> = [];

  private constructor(socket: net.Socket) {
    this.socket = socket;
    readline.createInterface({ input: socket }).on("line", (line) => {
      this.lines.push(line);
      const w = this.waiters;
      this.waiters = [];
      w.forEach((fn) => fn());
    });
  }

  static connect(path: string): Promise<RawIpc> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(path);
      socket.once("error", reject);
      socket.once("connect", () => resolve(new RawIpc(socket)));
    });
  }

  write(text: string): void {
    this.socket.write(text);
  }

  async nextMessage(timeoutMs = 4000): Promise<IpcMessage> {
    const start = Date.now();
    while (this.lines.length === 0) {
      if (Date.now() - start > timeoutMs) {
        throw new Error("no IPC line received");
      }
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
    const line = this.lines.shift() ?? "";
    return IpcMessageSchema.parse(JSON.parse(line));
  }

  get destroyed(): boolean {
    return this.socket.destroyed;
  }

  close(): void {
    this.socket.destroy();
  }
}

describe("service IPC line-JSON protocol errors", () => {
  const hello = (version = 1) =>
    `${JSON.stringify({
      ipcVersion: version,
      type: "hello",
      payload: { agentId: "raw-e2e", role: "test", pid: process.pid, platform: "win32", appVersion: "0", sessionUser: null },
    })}\n`;

  it("answers garbage with error{invalid_json} and keeps the connection usable", async () => {
    ctx = await createE2e({ ipc: true });
    await ctx.host.start();
    const raw = await RawIpc.connect(endpoint(ctx));
    try {
      raw.write("this is {not json\n");
      const err = await raw.nextMessage();
      expect(err).toMatchObject({ type: "error", payload: { errorCode: "invalid_json" } });

      raw.write(`${JSON.stringify({ ipcVersion: 1, type: "no.such.type" })}\n`);
      expect(await raw.nextMessage()).toMatchObject({ type: "error", payload: { errorCode: "invalid_message" } });

      raw.write(hello(2));
      expect(await raw.nextMessage()).toMatchObject({ type: "error", payload: { errorCode: "unsupported_version" } });

      // still alive: a valid hello now succeeds
      raw.write(hello());
      const ack = await raw.nextMessage();
      expect(ack.type).toBe("hello.ack");
      expect(raw.destroyed).toBe(false);

      // and a command round-trips with the same requestId
      const request = serviceRequest("service.state.get", {}, "service_ipc");
      raw.write(`${JSON.stringify({ ipcVersion: 1, type: "service.command", requestId: "r-1", payload: request })}\n`);
      let reply = await raw.nextMessage();
      while (reply.type === "event") {
        reply = await raw.nextMessage();
      }
      expect(reply).toMatchObject({ type: "service.command.result", requestId: "r-1" });
    } finally {
      raw.close();
    }
  });

  it("an invalid service.command payload yields invalid_message, not a crash", async () => {
    ctx = await createE2e({ ipc: true });
    await ctx.host.start();
    const raw = await RawIpc.connect(endpoint(ctx));
    try {
      raw.write(hello());
      expect((await raw.nextMessage()).type).toBe("hello.ack");
      raw.write(`${JSON.stringify({ ipcVersion: 1, type: "service.command", requestId: "r-2", payload: { commandName: 5 } })}\n`);
      expect(await raw.nextMessage()).toMatchObject({ type: "error", payload: { errorCode: "invalid_message" } });
      expect(ctx.host.getState().ipcEndpoint).toBe(endpoint(ctx));
    } finally {
      raw.close();
    }
  });
});
