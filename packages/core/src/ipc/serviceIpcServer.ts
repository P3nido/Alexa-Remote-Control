import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import readline from "node:readline";
import {
  DEFAULTS,
  IPC_VERSION,
  type DaemonEvent,
  type IpcMessage,
  type Logger,
  type ServiceCommandRequest,
  type ServiceCommandResult,
} from "@remoterelay/shared";
import { TypedEmitter, errorMessage, silentLogger } from "../util/index.js";
import {
  buildIpcError,
  encodeIpcMessage,
  failedCommandResult,
  parseIpcLine,
  type IpcConnectionInfo,
} from "./protocol.js";

export interface ServiceIpcServerOptions {
  endpoint: string;
  serviceVersion: string;
  capabilities: readonly string[];
  onCommand: (request: ServiceCommandRequest, connection: IpcConnectionInfo) => Promise<ServiceCommandResult>;
  logger?: Logger;
}

interface PendingProxy {
  request: ServiceCommandRequest;
  resolve: (result: ServiceCommandResult) => void;
  timer: NodeJS.Timeout;
}

interface Connection {
  socket: net.Socket;
  info: IpcConnectionInfo;
  helloOrder: number;
  pending: Map<string, PendingProxy>;
}

const isWindowsPipe = (endpoint: string): boolean => endpoint.startsWith("\\\\.\\pipe\\") || endpoint.startsWith("//./pipe/");

export class ServiceIpcServer {
  private readonly options: ServiceIpcServerOptions;
  private readonly logger: Logger;
  private readonly connections = new Set<Connection>();
  private readonly events = new TypedEmitter<{ connections: IpcConnectionInfo[] }>();
  private server: net.Server | null = null;
  private transportCounter = 0;
  private helloCounter = 0;
  private requestCounter = 0;

  constructor(options: ServiceIpcServerOptions) {
    this.options = options;
    this.logger = options.logger ?? silentLogger;
  }

  async start(): Promise<void> {
    if (this.server) {
      return;
    }
    const endpoint = this.options.endpoint;
    if (!isWindowsPipe(endpoint)) {
      await fs.mkdir(path.dirname(endpoint), { recursive: true });
      await fs.rm(endpoint, { force: true });
    }
    const server = net.createServer((socket) => this.handleSocket(socket));
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => reject(error);
      server.once("error", onError);
      server.listen(endpoint, () => {
        server.off("error", onError);
        resolve();
      });
    });
    server.on("error", (error) => this.logger.error("IPC server error", { message: error.message }));
    this.server = server;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) {
      return;
    }
    this.server = null;
    for (const connection of [...this.connections]) {
      connection.socket.destroy();
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (!isWindowsPipe(this.options.endpoint)) {
      await fs.rm(this.options.endpoint, { force: true });
    }
  }

  broadcastEvent(event: DaemonEvent): void {
    const line = encodeIpcMessage({ ipcVersion: IPC_VERSION, type: "event", payload: event });
    for (const connection of this.connections) {
      if (connection.info.agentId !== null && !connection.socket.destroyed) {
        connection.socket.write(line);
      }
    }
  }

  hasUserApp(): boolean {
    return this.newestUserApp() !== null;
  }

  requestUserApp(
    request: ServiceCommandRequest,
    timeoutMs: number = DEFAULTS.proxyRequestTimeoutMs,
  ): Promise<ServiceCommandResult> {
    const target = this.newestUserApp();
    if (!target) {
      return Promise.resolve(
        failedCommandResult(request, "service_proxy_user_app", "USER_SESSION_UNAVAILABLE", "No user app is connected"),
      );
    }
    const requestId = `req-${++this.requestCounter}-${globalThis.crypto.randomUUID()}`;
    return new Promise<ServiceCommandResult>((resolve) => {
      const timer = setTimeout(() => {
        target.pending.delete(requestId);
        resolve(failedCommandResult(request, "service_proxy_user_app", "TIMEOUT", "User app did not answer in time"));
      }, timeoutMs);
      target.pending.set(requestId, { request, resolve, timer });
      target.socket.write(
        encodeIpcMessage({ ipcVersion: IPC_VERSION, type: "proxy.request", requestId, payload: request }),
        (error) => {
          if (error) {
            clearTimeout(timer);
            target.pending.delete(requestId);
            resolve(
              failedCommandResult(request, "service_proxy_user_app", "USER_SESSION_UNAVAILABLE", errorMessage(error)),
            );
          }
        },
      );
    });
  }

  onConnectionChange(listener: (connections: IpcConnectionInfo[]) => void): () => void {
    return this.events.on("connections", listener);
  }

  private snapshot(): IpcConnectionInfo[] {
    return [...this.connections].map((c) => ({ ...c.info }));
  }

  private newestUserApp(): Connection | null {
    let best: Connection | null = null;
    for (const connection of this.connections) {
      if (connection.info.role !== "user_app" || connection.socket.destroyed) {
        continue;
      }
      if (!best || connection.helloOrder > best.helloOrder) {
        best = connection;
      }
    }
    return best;
  }

  private send(connection: Connection, message: IpcMessage): void {
    if (!connection.socket.destroyed) {
      connection.socket.write(encodeIpcMessage(message));
    }
  }

  private handleSocket(socket: net.Socket): void {
    const connection: Connection = {
      socket,
      info: { transportId: `transport-${++this.transportCounter}`, agentId: null, role: null },
      helloOrder: 0,
      pending: new Map(),
    };
    this.connections.add(connection);
    const lines = readline.createInterface({ input: socket, crlfDelay: Infinity });
        // socket errors are handled on the socket itself; readline would otherwise rethrow them
    lines.on("error", () => undefined);
    lines.on("line", (line) => {
      if (line.trim() === "") {
        return;
      }
      void this.handleLine(connection, line);
    });
    socket.on("error", (error) => this.logger.debug("IPC socket error", { message: error.message }));
    socket.on("close", () => {
      lines.close();
      this.connections.delete(connection);
      for (const [requestId, pending] of connection.pending) {
        clearTimeout(pending.timer);
        pending.resolve(
          failedCommandResult(
            pending.request,
            "service_proxy_user_app",
            "USER_SESSION_UNAVAILABLE",
            "User app disconnected",
          ),
        );
        connection.pending.delete(requestId);
      }
      if (connection.info.agentId !== null) {
        this.events.emit("connections", this.snapshot());
      }
    });
  }

  private async handleLine(connection: Connection, line: string): Promise<void> {
    const parsed = parseIpcLine(line);
    if (!parsed.ok) {
      this.send(connection, parsed.error);
      return;
    }
    const message = parsed.message;
    switch (message.type) {
      case "hello": {
        connection.info.agentId = message.payload.agentId;
        connection.info.role = message.payload.role;
        connection.helloOrder = ++this.helloCounter;
        this.send(connection, {
          ipcVersion: IPC_VERSION,
          type: "hello.ack",
          payload: {
            transportId: connection.info.transportId,
            serviceVersion: this.options.serviceVersion,
            capabilities: [...this.options.capabilities],
          },
        });
        this.events.emit("connections", this.snapshot());
        return;
      }
      case "service.command": {
        try {
          const result = await this.options.onCommand(message.payload, { ...connection.info });
          this.send(connection, {
            ipcVersion: IPC_VERSION,
            type: "service.command.result",
            requestId: message.requestId,
            payload: result,
          });
        } catch (error) {
          this.logger.error("IPC command handler failed", { message: errorMessage(error) });
          this.send(connection, buildIpcError("internal_error", "Command handler failed", message.requestId));
        }
        return;
      }
      case "proxy.response": {
        const pending = connection.pending.get(message.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          connection.pending.delete(message.requestId);
          pending.resolve(message.payload);
        }
        return;
      }
      default:
        this.send(
          connection,
          buildIpcError("invalid_message", `Unexpected message type ${message.type}`, "requestId" in message ? message.requestId : undefined),
        );
    }
  }
}
