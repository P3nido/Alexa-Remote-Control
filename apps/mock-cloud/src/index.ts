import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";
import {
  DEFAULTS,
  type AlexaCommandAck,
  type Clock,
  type DevPublishCommandRequest,
  type DevPublishCommandResponse,
  type DevSetPlanRequest,
  type KnownPlan,
  type Logger,
  type SubscriptionStatus,
  type TelemetryMessage,
} from "@remoterelay/shared";
import { CloudApp } from "./app.js";
import { MockBroker } from "./broker.js";
import { createMockCa } from "./ca.js";
import { MockCloudError } from "./errors.js";
import { Router } from "./http/router.js";
import { registerAllRoutes } from "./http/routes/index.js";
import { MockStore, type RejectedMessage, type UserRecord } from "./store.js";
import { errorMessage, silentLogger } from "./util.js";

export { MockCloudError } from "./errors.js";
export type { RejectedMessage } from "./store.js";

export interface MockCloudOptions {
  host?: string;
  httpPort?: number;
  mqttPort?: number;
  seedUsers?: Array<{
    email: string;
    password: string;
    plan: KnownPlan;
    status?: SubscriptionStatus;
    expiresAt?: string | null;
  }>;
  /** JSON persistence file (users, devices, device credentials); null/undefined = in-memory. */
  dataFile?: string | null;
  tokenTtlSeconds?: number;
  logger?: Logger;
  /** Test hook: time source for token/trial/plan expiry. Defaults to the system clock. */
  clock?: Clock;
}

export interface MockCloudHandle {
  httpUrl: string;
  mqttUrl: string;
  close(): Promise<void>;
  publishCommand(deviceId: string, command: DevPublishCommandRequest): Promise<DevPublishCommandResponse>;
  waitForAck(deviceId: string, commandId: string, timeoutMs?: number): Promise<AlexaCommandAck>;
  listTelemetry(deviceId: string): TelemetryMessage[];
  setUserPlan(email: string, body: DevSetPlanRequest): void;
  /** Acks/telemetry that failed schema validation (extra over the base contract). */
  listRejected(deviceId: string): RejectedMessage[];
  /** PEM of the mock CA that signs device certificates (extra over the base contract). */
  readonly caPem: string;
}

export const DEFAULT_SEED_USERS: NonNullable<MockCloudOptions["seedUsers"]> = [
  { email: "demo@remoterelay.test", password: "demo-password", plan: "pro", status: "active" },
  { email: "free@remoterelay.test", password: "free-password", plan: "free", status: "active" },
  { email: "ultimate@remoterelay.test", password: "ultimate-password", plan: "ultimate", status: "active" },
];

const MAX_BODY_BYTES = 256 * 1024;

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once("error", onError);
    server.listen(port, host, () => {
      server.off("error", onError);
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : port);
    });
  });
}

function closeServer(server: Server, sockets: Set<Socket>): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
    server.closeIdleConnections();
    for (const socket of sockets) {
      socket.destroy();
    }
  });
}

/** Browsers/clients need a concrete address in URLs even when bound to a wildcard. */
function urlHost(host: string): string {
  if (host === "0.0.0.0" || host === "::" || host === "") {
    return "127.0.0.1";
  }
  return host.includes(":") ? `[${host}]` : host;
}

export async function startMockCloud(options: MockCloudOptions = {}): Promise<MockCloudHandle> {
  const host = options.host ?? "127.0.0.1";
  const logger = options.logger ?? silentLogger;
  const clock: Clock = options.clock ?? { now: () => new Date() };

  const store = new MockStore({
    clock,
    tokenTtlSeconds: options.tokenTtlSeconds ?? 3600,
    dataFile: options.dataFile ?? null,
  });
  for (const seed of options.seedUsers ?? DEFAULT_SEED_USERS) {
    store.addUser(seed);
  }

  let httpUrl = "";
  let mqttUrl = "";
  const app = new CloudApp({
    store,
    ca: createMockCa(clock.now()),
    clock,
    getHttpUrl: () => httpUrl,
    getMqttUrl: () => mqttUrl,
    logger,
  });

  const router = new Router<UserRecord>({
    maxBodyBytes: MAX_BODY_BYTES,
    authenticate: (token) => store.authenticate(token),
    logger,
  });
  registerAllRoutes(router, app);

  const broker = new MockBroker({
    host,
    port: options.mqttPort ?? DEFAULTS.mockMqttPort,
    lookupDevice: (clientId) => {
      const creds = store.findCredentialsByClientId(clientId);
      return creds
        ? {
            deviceId: creds.deviceId,
            thingName: creds.thingName,
            clientId: creds.clientId,
            username: creds.username,
            password: creds.password,
          }
        : null;
    },
    onDeviceMessage: (message) => app.handleDeviceMessage(message),
    logger,
  });
  app.attachBroker(broker);

  const sockets = new Set<Socket>();
  const httpServer = createServer((req, res) => {
    router.handle(req, res).catch((error: unknown) => {
      logger.error(`http handler failed: ${errorMessage(error)}`);
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" });
      }
      res.end(JSON.stringify({ error: "internal_error", message: "Internal server error" }));
    });
  });
  httpServer.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  try {
    const httpPort = await listen(httpServer, options.httpPort ?? DEFAULTS.mockHttpPort, host);
    httpUrl = `http://${urlHost(host)}:${httpPort}`;
    const mqtt = await broker.start();
    mqttUrl = `mqtt://${urlHost(host)}:${mqtt.port}`;
  } catch (error) {
    await closeServer(httpServer, sockets);
    await broker.stop();
    throw error;
  }
  logger.info(`mock cloud listening: http ${httpUrl}, mqtt ${mqttUrl}`);

  let closed = false;
  return {
    httpUrl,
    mqttUrl,
    caPem: app.caPem,
    async close() {
      if (closed) {
        return;
      }
      closed = true;
      await broker.stop();
      await closeServer(httpServer, sockets);
    },
    publishCommand: (deviceId, command) => app.publishCommand(deviceId, command),
    waitForAck: (deviceId, commandId, timeoutMs) => app.waitForAck(deviceId, commandId, timeoutMs),
    listTelemetry: (deviceId) => app.listTelemetry(deviceId),
    listRejected: (deviceId) => store.listRejected(deviceId),
    setUserPlan(email, body) {
      if (!store.getUser(email)) {
        throw new MockCloudError(404, "user_not_found", `Unknown user ${email}`);
      }
      store.setPlan(email, body.plan, body.status, body.expiresAt);
    },
  };
}
