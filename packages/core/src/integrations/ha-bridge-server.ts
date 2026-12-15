import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  HA_BRIDGE_ROUTES,
  HA_PAIRING_CODE_TTL_SECONDS,
  HaCommandRequestSchema,
  HaPairingExchangeRequestSchema,
} from "@remoterelay/shared";
import type {
  Clock,
  HaDeviceResponse,
  HomeAssistantBridgeStatus,
  Logger,
  SecureStore,
  ServiceCommandRequest,
  ServiceCommandResult,
} from "@remoterelay/shared";
import { createId, errorMessage, silentLogger, systemClock } from "../util/index.js";

const MAX_BODY_BYTES = 64 * 1024;
const ALLOWED_HOSTS: readonly string[] = ["127.0.0.1", "::1"];
/** Host header names accepted (DNS-rebinding guard: a browser page on another domain resolved to 127.0.0.1 sends its own name). */
const ALLOWED_HOST_HEADER_NAMES: readonly string[] = ["127.0.0.1", "localhost", "[::1]"];
/** Wrong pairing codes tolerated before the active code is burned (brute-force guard on a 6-digit code). */
const MAX_PAIRING_ATTEMPTS = 5;

function hostHeaderName(value: string | undefined): string | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end > 0 ? trimmed.slice(0, end + 1) : null;
  }
  return trimmed.split(":")[0] ?? null;
}

export interface HomeAssistantBridgeServerOptions {
  host?: string;
  port: number;
  executeCommand: (request: ServiceCommandRequest) => Promise<ServiceCommandResult>;
  getDevice: () => Promise<HaDeviceResponse>;
  tokenStore?: SecureStore<{ tokenHashes: string[] }>;
  clock?: Clock;
  logger?: Logger;
  version?: string;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function safeEqualStrings(a: string, b: string): boolean {
  const left = createHash("sha256").update(a, "utf8").digest();
  const right = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(left, right);
}

/** Local Home Assistant bridge: loopback-only HTTP with a pairing-code -> bearer token exchange. */
export class HomeAssistantBridgeServer {
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly executeCommand: HomeAssistantBridgeServerOptions["executeCommand"];
  private readonly getDevice: HomeAssistantBridgeServerOptions["getDevice"];
  private readonly tokenStore: SecureStore<{ tokenHashes: string[] }> | undefined;
  private readonly clock: Clock;
  private readonly logger: Logger;
  private readonly version: string;

  private server: Server | null = null;
  private port: number | null = null;
  private tokenHashes = new Set<string>();
  private pairingCode: string | null = null;
  private pairingExpiresAtMs = 0;
  private failedPairingAttempts = 0;
  private lastCommandAt: string | null = null;
  private lastError: string | null = null;

  constructor(options: HomeAssistantBridgeServerOptions) {
    const host = options.host ?? "127.0.0.1";
    if (!ALLOWED_HOSTS.includes(host)) {
      throw new Error(`HA bridge must bind to loopback only (got "${host}")`);
    }
    this.host = host;
    this.requestedPort = options.port;
    this.executeCommand = options.executeCommand;
    this.getDevice = options.getDevice;
    this.tokenStore = options.tokenStore;
    this.clock = options.clock ?? systemClock;
    this.logger = options.logger ?? silentLogger;
    this.version = options.version ?? "0.1.0";
  }

  async start(): Promise<{ port: number }> {
    if (this.server) {
      return { port: this.port ?? this.requestedPort };
    }
    if (this.tokenStore) {
      try {
        const stored = await this.tokenStore.load();
        this.tokenHashes = new Set(stored?.tokenHashes ?? []);
      } catch (error) {
        this.lastError = errorMessage(error);
        this.logger.warn("could not load HA token store", { error: this.lastError });
      }
    }
    const server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        this.lastError = error.message;
        reject(error);
      };
      server.once("error", onError);
      server.listen(this.requestedPort, this.host, () => {
        server.off("error", onError);
        resolve();
      });
    });
    this.server = server;
    this.port = (server.address() as AddressInfo).port; // listening TCP server always yields AddressInfo
    this.lastError = null;
    this.logger.info("HA bridge listening", { host: this.host, port: this.port });
    return { port: this.port };
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.port = null;
    if (!server) {
      return;
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  refreshPairingCode(): HomeAssistantBridgeStatus {
    this.pairingCode = String(randomInt(0, 1_000_000)).padStart(6, "0");
    this.pairingExpiresAtMs = this.clock.now().getTime() + HA_PAIRING_CODE_TTL_SECONDS * 1000;
    this.failedPairingAttempts = 0;
    return this.status();
  }

  status(): HomeAssistantBridgeStatus {
    const codeActive = this.activePairingCode() !== null;
    return {
      enabled: true,
      listening: this.server !== null,
      host: this.host,
      port: this.port,
      pairingCode: codeActive ? this.pairingCode : null,
      pairingCodeExpiresAt: codeActive ? new Date(this.pairingExpiresAtMs).toISOString() : null,
      pairedClients: this.tokenHashes.size,
      lastCommandAt: this.lastCommandAt,
      lastError: this.lastError,
    };
  }

  private activePairingCode(): string | null {
    if (this.pairingCode === null || this.clock.now().getTime() >= this.pairingExpiresAtMs) {
      return null;
    }
    return this.pairingCode;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const hostName = hostHeaderName(req.headers.host);
      if (hostName === null || !ALLOWED_HOST_HEADER_NAMES.includes(hostName)) {
        throw new HttpError(421, "misdirected_request", "Host header must name the loopback address");
      }
      const path = (req.url ?? "/").split("?")[0] ?? "/";
      const method = req.method ?? "GET";
      switch (path) {
        case HA_BRIDGE_ROUTES.health:
          this.requireMethod(method, "GET");
          this.sendJson(res, 200, {
            ok: true,
            service: "remoterelay-ha-bridge",
            version: this.version,
            paired: this.tokenHashes.size > 0,
          });
          return;
        case HA_BRIDGE_ROUTES.pairingExchange:
          this.requireMethod(method, "POST");
          await this.handleExchange(req, res);
          return;
        case HA_BRIDGE_ROUTES.device:
          this.requireMethod(method, "GET");
          this.requireBearer(req);
          this.sendJson(res, 200, await this.getDevice());
          return;
        case HA_BRIDGE_ROUTES.commands:
          this.requireMethod(method, "POST");
          this.requireBearer(req);
          await this.handleCommand(req, res);
          return;
        default:
          throw new HttpError(404, "not_found", "Unknown route");
      }
    } catch (error) {
      if (error instanceof HttpError) {
        this.sendJson(res, error.status, { error: error.code, message: error.message });
        return;
      }
      this.lastError = errorMessage(error);
      this.logger.error("HA bridge request failed", { error: this.lastError });
      this.sendJson(res, 500, { error: "internal_error", message: "Internal error" });
    }
  }

  private requireMethod(actual: string, expected: string): void {
    if (actual !== expected) {
      throw new HttpError(405, "method_not_allowed", `Use ${expected}`);
    }
  }

  private requireBearer(req: IncomingMessage): void {
    const header = req.headers.authorization ?? "";
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    const token = match?.[1];
    if (!token) {
      throw new HttpError(401, "unauthorized", "Missing bearer token");
    }
    const hash = sha256Hex(token);
    let known = false;
    for (const stored of this.tokenHashes) {
      if (safeEqualStrings(stored, hash)) {
        known = true;
      }
    }
    if (!known) {
      throw new HttpError(401, "unauthorized", "Invalid bearer token");
    }
  }

  private async readJsonBody(req: IncomingMessage): Promise<unknown> {
    const declared = Number(req.headers["content-length"] ?? "0");
    let total = 0;
    let tooLarge = Number.isFinite(declared) && declared > MAX_BODY_BYTES;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      const buffer = chunk as Buffer;
      total += buffer.length;
      if (total > MAX_BODY_BYTES) {
        tooLarge = true; // keep draining so the client can read the 413 response
      } else {
        chunks.push(buffer);
      }
    }
    if (tooLarge) {
      throw new HttpError(413, "payload_too_large", "Request body exceeds 64 KiB");
    }
    const text = Buffer.concat(chunks).toString("utf8");
    if (text.trim() === "") {
      throw new HttpError(400, "invalid_json", "Body must be JSON");
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new HttpError(400, "invalid_json", "Body is not valid JSON");
    }
  }

  private async handleExchange(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await this.readJsonBody(req);
    const parsed = HaPairingExchangeRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpError(400, "invalid_request", "pairingCode (6 digits) and clientName are required");
    }
    const active = this.activePairingCode();
    if (active === null || !safeEqualStrings(active, parsed.data.pairingCode)) {
      if (active !== null) {
        this.failedPairingAttempts += 1;
        if (this.failedPairingAttempts >= MAX_PAIRING_ATTEMPTS) {
          // too many wrong guesses: burn the code; the user has to generate a new one
          this.pairingCode = null;
          this.pairingExpiresAtMs = 0;
        }
      }
      throw new HttpError(401, "invalid_pairing_code", "Pairing code is wrong or expired");
    }
    // single use: burn the code before anything else can race it
    this.pairingCode = null;
    this.pairingExpiresAtMs = 0;
    const device = await this.getDevice();
    const token = randomBytes(32).toString("base64url");
    this.tokenHashes.add(sha256Hex(token));
    if (this.tokenStore) {
      await this.tokenStore.save({ tokenHashes: [...this.tokenHashes] });
    }
    this.logger.info("HA client paired", { clientName: parsed.data.clientName });
    this.sendJson(res, 200, { token, deviceId: device.deviceId });
  }

  private async handleCommand(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await this.readJsonBody(req);
    const parsed = HaCommandRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpError(400, "invalid_command", "commandName must be one of the allowed commands and args an object");
    }
    const now = this.clock.now().toISOString();
    const result = await this.executeCommand({
      commandId: createId("ha"),
      commandName: parsed.data.commandName,
      args: parsed.data.args,
      origin: "home_assistant",
      requestedAt: now,
    });
    this.lastCommandAt = now;
    this.sendJson(res, 200, result);
  }

  private sendJson(res: ServerResponse, status: number, payload: unknown): void {
    if (res.headersSent) {
      return;
    }
    const text = JSON.stringify(payload);
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(text),
      "cache-control": "no-store",
    });
    res.end(text);
  }
}
