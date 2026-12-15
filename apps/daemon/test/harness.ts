import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { connect as mqttConnect } from "mqtt";
import { startMockCloud, type MockCloudHandle } from "@remoterelay/mock-cloud";
import {
  CloudApiClient,
  PlaintextTestProtector,
  createRecordingProcessRunner,
  type MqttConnectFn,
} from "@remoterelay/core";
import type {
  AuthSessionSync,
  CloudDevice,
  Logger,
  ServiceCommandRequest,
  ServiceCommandResult,
  ServiceHostApi,
} from "@remoterelay/shared";
import { createServiceHost, type ServiceHostOptions } from "../src/index.js";

export const TEST_MAC = "aa:bb:cc:dd:ee:ff";

export function uniqueIpcEndpoint(tmpDir: string): string {
  const id = randomUUID();
  return process.platform === "win32" ? `\\\\.\\pipe\\remoterelay-test-${id}` : path.join(tmpDir, `rr-${id}.sock`);
}

export interface LogLine {
  level: string;
  message: string;
  meta: unknown;
}

export function collectingLogger(lines: LogLine[]): Logger {
  const push = (level: string) => (message: string, meta?: unknown) => {
    lines.push({ level, message, meta: meta ?? {} });
  };
  return { debug: push("debug"), info: push("info"), warn: push("warn"), error: push("error") };
}

export interface Harness {
  cloud: MockCloudHandle;
  host: ServiceHostApi;
  api: CloudApiClient;
  device: CloudDevice;
  sync: AuthSessionSync;
  dataDir: string;
  tmpDir: string;
  logs: LogLine[];
  secrets: string[];
  /** MQTT clients created by the host (for injecting raw messages) */
  mqttClients: Array<ReturnType<MqttConnectFn>>;
  powerRunner: ReturnType<typeof createRecordingProcessRunner>;
  close(): Promise<void>;
}

export interface HarnessOptions {
  email?: string;
  password?: string;
  ipc?: boolean;
  host?: Partial<ServiceHostOptions>;
}

/** Real in-process mock cloud + a logged-in user + a service host (not started). */
export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const email = options.email ?? "demo@remoterelay.test";
  const password = options.password ?? "demo-password";
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rr-daemon-"));
  const dataDir = path.join(tmpDir, "data");
  const cloud = await startMockCloud({ host: "127.0.0.1", httpPort: 0, mqttPort: 0 });
  const api = new CloudApiClient({ baseUrl: cloud.httpUrl });
  const tokens = await api.loginWithPassword({ email, password });
  const authed = new CloudApiClient({ baseUrl: cloud.httpUrl, getAccessToken: () => tokens.accessToken });
  const device = await authed.upsertDevice({
    displayName: "Test PC",
    platform: "windows",
    macAddresses: [TEST_MAC],
  });

  const logs: LogLine[] = [];
  const mqttClients: Array<ReturnType<MqttConnectFn>> = [];
  const powerRunner = createRecordingProcessRunner();
  const connect: MqttConnectFn = (url, opts) => {
    const client = mqttConnect(url, opts);
    mqttClients.push(client);
    return client;
  };
  const host = createServiceHost({
    dataDir,
    apiBaseUrl: cloud.httpUrl,
    platform: "win32",
    env: {},
    ipcEndpoint: options.ipc ? uniqueIpcEndpoint(tmpDir) : null,
    haBridgePort: null,
    sensorPollSeconds: null,
    powerDryRun: true,
    processRunner: powerRunner,
    secretProtector: new PlaintextTestProtector(),
    logger: collectingLogger(logs),
    hostname: "test-host",
    macAddresses: [TEST_MAC],
    mqttConnect: connect,
    licenseRefreshMs: 3_600_000,
    ...options.host,
  });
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
    api: authed,
    device,
    sync,
    dataDir,
    tmpDir,
    logs,
    secrets: [tokens.accessToken, tokens.refreshToken, password],
    mqttClients,
    powerRunner,
    close: async () => {
      await host.stop();
      await cloud.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    },
  };
}

/** start -> syncAuth -> ensureAlexaProvisioned -> connected. */
export async function bringOnline(harness: Harness): Promise<void> {
  await harness.host.start();
  await harness.host.syncAuth(harness.sync);
  const status = await harness.host.ensureAlexaProvisioned();
  if (status.mqttState !== "connected") {
    throw new Error(`expected connected, got ${status.mqttState}: ${status.lastError ?? ""}`);
  }
}

export function request(commandName: string, args: ServiceCommandRequest["args"] = {}): ServiceCommandRequest {
  return {
    commandId: `cmd-${randomUUID()}`,
    commandName,
    args,
    origin: "desktop_ui",
    requestedAt: new Date().toISOString(),
  };
}

export function okProxyResult(req: ServiceCommandRequest): ServiceCommandResult {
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
  };
}

export async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("waitFor timed out");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
