import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { connect as mqttConnect } from "mqtt";
import { startMockCloud, type MockCloudHandle, type MockCloudOptions } from "@remoterelay/mock-cloud";
import {
  CloudApiClient,
  MockCameraAdapter,
  PlaintextTestProtector,
  StubRtcSessionHandler,
  createRecordingProcessRunner,
  type MqttConnectFn,
} from "@remoterelay/core";
import { createServiceHost, type ServiceHostOptions } from "@remoterelay/daemon";
import type {
  AlexaCommandAck,
  AuthSessionSync,
  CloudDevice,
  ServiceCommandRequest,
  ServiceCommandResult,
  ServiceHostApi,
  UserAppProxyHandler,
} from "@remoterelay/shared";

export const E2E_MAC = "02:00:00:00:00:01";
export const E2E_HOSTNAME = "e2e-host";

export function uniqueIpcEndpoint(tmpDir: string): string {
  const id = randomUUID();
  return process.platform === "win32" ? `\\\\.\\pipe\\remoterelay-e2e-${id}` : path.join(tmpDir, `rr-${id}.sock`);
}

export interface E2eContext {
  cloud: MockCloudHandle;
  host: ServiceHostApi;
  /** authenticated cloud client for the logged-in user */
  api: CloudApiClient;
  device: CloudDevice;
  sync: AuthSessionSync;
  email: string;
  tmpDir: string;
  dataDir: string;
  ipcEndpoint: string | null;
  powerRunner: ReturnType<typeof createRecordingProcessRunner>;
  /** raw MQTT clients created by the host (used for raw payload injection) */
  mqttClients: Array<ReturnType<MqttConnectFn>>;
  /** every ack the host emitted (in order) */
  acks: AlexaCommandAck[];
  close(): Promise<void>;
}

export interface E2eOptions {
  email?: string;
  password?: string;
  ipc?: boolean;
  host?: Partial<ServiceHostOptions>;
  cloud?: MockCloudOptions;
  /** skip device upsert (caller does it) */
  skipDevice?: boolean;
}

export async function createE2e(options: E2eOptions = {}): Promise<E2eContext> {
  const email = options.email ?? "demo@remoterelay.test";
  const password = options.password ?? "demo-password";
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rr-e2e-"));
  const dataDir = path.join(tmpDir, "data");
  const cloud = await startMockCloud({ host: "127.0.0.1", httpPort: 0, mqttPort: 0, ...options.cloud });
  const anon = new CloudApiClient({ baseUrl: cloud.httpUrl });
  const tokens = await anon.loginWithPassword({ email, password });
  const api = new CloudApiClient({ baseUrl: cloud.httpUrl, getAccessToken: () => tokens.accessToken });
  const device = await api.upsertDevice({ displayName: "E2E PC", platform: "windows", macAddresses: [E2E_MAC] });

  const powerRunner = createRecordingProcessRunner();
  const mqttClients: Array<ReturnType<MqttConnectFn>> = [];
  const connect: MqttConnectFn = (url, opts) => {
    const client = mqttConnect(url, opts);
    mqttClients.push(client);
    return client;
  };
  const ipcEndpoint = options.ipc ? uniqueIpcEndpoint(tmpDir) : null;
  const host = createServiceHost({
    dataDir,
    apiBaseUrl: cloud.httpUrl,
    platform: "win32",
    env: {},
    ipcEndpoint,
    haBridgePort: null,
    sensorPollSeconds: null,
    powerDryRun: true,
    processRunner: powerRunner,
    secretProtector: new PlaintextTestProtector(),
    hostname: E2E_HOSTNAME,
    macAddresses: [E2E_MAC],
    mqttConnect: connect,
    licenseRefreshMs: 3_600_000,
    ...options.host,
  });
  const acks: AlexaCommandAck[] = [];
  host.onAck((ack) => acks.push(ack));
  const sync: AuthSessionSync = {
    session: {
      apiBaseUrl: cloud.httpUrl,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: new Date(Date.now() + tokens.expiresIn * 1000).toISOString(),
      userEmail: tokens.userEmail,
      cloudDeviceId: device.id,
    },
  };
  return {
    cloud,
    host,
    api,
    device,
    sync,
    email,
    tmpDir,
    dataDir,
    ipcEndpoint,
    powerRunner,
    mqttClients,
    acks,
    close: async () => {
      await host.stop();
      await cloud.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    },
  };
}

/** start -> syncAuth -> ensureAlexaProvisioned; throws unless MQTT is connected. */
export async function bringOnline(ctx: E2eContext): Promise<void> {
  await ctx.host.start();
  await ctx.host.syncAuth(ctx.sync);
  const status = await ctx.host.ensureAlexaProvisioned();
  if (status.mqttState !== "connected") {
    throw new Error(`expected connected, got ${status.mqttState}: ${status.lastError ?? ""}`);
  }
}

let commandCounter = 0;
export function uniqueCommandId(prefix = "e2e"): string {
  commandCounter += 1;
  return `${prefix}-${commandCounter}-${randomUUID().slice(0, 8)}`;
}

/** Publish a wire command through the mock cloud (simulated Alexa Lambda) and wait for its ack. */
export async function sendAlexa(
  ctx: E2eContext,
  command: Record<string, unknown> & { action: string },
  timeoutMs = 8000,
): Promise<AlexaCommandAck> {
  const commandId = uniqueCommandId(command.action);
  await ctx.cloud.publishCommand(ctx.device.id, { ...command, commandId } as never);
  return ctx.cloud.waitForAck(ctx.device.id, commandId, timeoutMs);
}

/**
 * Deliver a raw payload on the device command topic. The broker ACL forbids any client but the
 * cloud from publishing there, so this emits on the daemon's own MQTT client (as if the broker had
 * delivered it). Resolves with the next ack the host emits.
 */
export async function injectRaw(ctx: E2eContext, raw: string | Buffer, timeoutMs = 5000): Promise<AlexaCommandAck> {
  const client = ctx.mqttClients.at(-1);
  const topic = ctx.host.getAlexaStatus().topics?.command;
  if (!client || !topic) {
    throw new Error("host MQTT client not ready");
  }
  const seen = ctx.acks.length;
  client.emit("message", topic, typeof raw === "string" ? Buffer.from(raw, "utf8") : raw, {} as never);
  await waitFor(() => ctx.acks.length > seen, timeoutMs);
  const ack = ctx.acks[seen];
  if (!ack) {
    throw new Error("no ack");
  }
  return ack;
}

export function makeServiceResult(
  req: ServiceCommandRequest,
  patch: Partial<ServiceCommandResult> = {},
): ServiceCommandResult {
  return {
    commandId: req.commandId,
    commandName: req.commandName,
    ok: true,
    route: "service_proxy_user_app",
    status: "SUCCEEDED",
    errorCode: null,
    errorMessage: null,
    execution: { status: "completed", exitCode: null, stdout: "", stderr: "" },
    data: null,
    snapshot: null,
    rtcSession: null,
    powerState: null,
    ...patch,
  };
}

export interface FakeUserApp {
  handler: UserAppProxyHandler;
  seen: ServiceCommandRequest[];
  camera: MockCameraAdapter;
}

/** In-process user-app proxy handler backed by MockCameraAdapter / StubRtcSessionHandler. */
export function createFakeUserApp(): FakeUserApp {
  const camera = new MockCameraAdapter();
  const rtc = new StubRtcSessionHandler();
  const seen: ServiceCommandRequest[] = [];
  const handler: UserAppProxyHandler = async (req) => {
    seen.push(req);
    const args = req.args;
    const cameraId = typeof args["cameraId"] === "string" ? args["cameraId"] : "computer_webcam";
    if (req.commandName.endsWith(".snapshot")) {
      return makeServiceResult(req, { snapshot: await camera.snapshot(cameraId) });
    }
    if (req.commandName.endsWith(".capture.set")) {
      await camera.setCaptureEnabled(cameraId, args["enabled"] === true);
      return makeServiceResult(req);
    }
    if (req.commandName.endsWith(".rtc_session.offer")) {
      const offer = args["offer"];
      const sdp = typeof offer === "object" && offer !== null && "value" in offer ? String(offer.value) : "";
      const sessionId = typeof args["sessionId"] === "string" ? args["sessionId"] : "";
      const answer = await rtc.handleOffer({ sessionId, cameraId, sdp });
      return makeServiceResult(req, {
        rtcSession: { sessionId, generatedAt: new Date().toISOString(), answer },
      });
    }
    return makeServiceResult(req);
  };
  return { handler, seen, camera };
}

export function serviceRequest(
  commandName: string,
  args: ServiceCommandRequest["args"] = {},
  origin: ServiceCommandRequest["origin"] = "desktop_ui",
): ServiceCommandRequest {
  return { commandId: uniqueCommandId("svc"), commandName, args, origin, requestedAt: new Date().toISOString() };
}

export async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("waitFor timed out");
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
