import net from "node:net";
import os from "node:os";
import readline from "node:readline";
import {
  DEFAULTS,
  IPC_VERSION,
  type DaemonEvent,
  type IpcAgentRole,
  type Logger,
  type ServiceCommandRequest,
  type ServiceCommandResult,
  type UserAppProxyHandler,
} from "@remoterelay/shared";
import { TypedEmitter, createId, errorMessage, silentLogger } from "../util/index.js";
import { encodeIpcMessage, failedCommandResult, parseIpcLine } from "./protocol.js";

export type ServiceIpcClientState = "connected" | "connecting" | "disconnected";

export interface ServiceIpcClientOptions {
  endpoint: string;
  agentId: string;
  role: IpcAgentRole;
  appVersion: string;
  onProxyRequest?: UserAppProxyHandler;
  reconnectMs?: number;
  logger?: Logger;
}

interface PendingCommand {
  request: ServiceCommandRequest;
  resolve: (result: ServiceCommandResult) => void;
  timer: NodeJS.Timeout;
}

export class ServiceIpcClient {
  private readonly options: ServiceIpcClientOptions;
  private readonly logger: Logger;
  private readonly reconnectMs: number;
  private readonly emitter = new TypedEmitter<{ event: DaemonEvent; state: ServiceIpcClientState }>();
  private readonly pending = new Map<string, PendingCommand>();
  private socket: net.Socket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private closed = false;
  private isConnected = false;

  constructor(options: ServiceIpcClientOptions) {
    this.options = options;
    this.logger = options.logger ?? silentLogger;
    this.reconnectMs = options.reconnectMs ?? 2000;
  }

  get connected(): boolean {
    return this.isConnected;
  }

  /** Resolves on hello.ack; rejects on connection failure (the first connect is never retried). */
  async connect(): Promise<void> {
    this.closed = false;
    await this.openSocket();
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      await new Promise<void>((resolve) => {
        socket.once("close", () => resolve());
        socket.destroy();
      });
    }
    this.markDisconnected();
  }

  sendCommand(
    request: ServiceCommandRequest,
    timeoutMs: number = DEFAULTS.ipcRequestTimeoutMs,
  ): Promise<ServiceCommandResult> {
    const socket = this.socket;
    if (!socket || !this.isConnected) {
      return Promise.resolve(failedCommandResult(request, "service", "SERVICE_UNAVAILABLE", "Not connected to service"));
    }
    const requestId = createId("req");
    return new Promise<ServiceCommandResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        resolve(failedCommandResult(request, "service", "TIMEOUT", "Service did not answer in time"));
      }, timeoutMs);
      this.pending.set(requestId, { request, resolve, timer });
      socket.write(
        encodeIpcMessage({ ipcVersion: IPC_VERSION, type: "service.command", requestId, payload: request }),
      );
    });
  }

  onEvent(listener: (event: DaemonEvent) => void): () => void {
    return this.emitter.on("event", listener);
  }

  onStateChange(listener: (state: ServiceIpcClientState) => void): () => void {
    return this.emitter.on("state", listener);
  }

  private openSocket(): Promise<void> {
    this.emitter.emit("state", "connecting");
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const socket = net.connect(this.options.endpoint);
      this.socket = socket;
      const lines = readline.createInterface({ input: socket, crlfDelay: Infinity });

          // socket errors are handled on the socket itself; readline would otherwise rethrow them
    lines.on("error", () => undefined);
      socket.on("connect", () => {
        socket.write(
          encodeIpcMessage({
            ipcVersion: IPC_VERSION,
            type: "hello",
            payload: {
              agentId: this.options.agentId,
              role: this.options.role,
              pid: process.pid,
              platform: process.platform,
              appVersion: this.options.appVersion,
              sessionUser: safeUserName(),
            },
          }),
        );
      });
      lines.on("line", (line) => {
        if (line.trim() === "") {
          return;
        }
        const parsed = parseIpcLine(line);
        if (!parsed.ok) {
          this.logger.warn("Ignoring malformed IPC line from service");
          return;
        }
        const message = parsed.message;
        switch (message.type) {
          case "hello.ack":
            this.isConnected = true;
            this.emitter.emit("state", "connected");
            if (!settled) {
              settled = true;
              resolve();
            }
            return;
          case "service.command.result": {
            const entry = this.pending.get(message.requestId);
            if (entry) {
              clearTimeout(entry.timer);
              this.pending.delete(message.requestId);
              entry.resolve(message.payload);
            }
            return;
          }
          case "error": {
            const entry = message.requestId ? this.pending.get(message.requestId) : undefined;
            if (entry && message.requestId) {
              clearTimeout(entry.timer);
              this.pending.delete(message.requestId);
              entry.resolve(failedCommandResult(entry.request, "service", message.payload.errorCode, message.payload.message));
            } else {
              this.logger.warn("IPC error from service", { errorCode: message.payload.errorCode });
            }
            return;
          }
          case "event":
            this.emitter.emit("event", message.payload);
            return;
          case "proxy.request":
            void this.answerProxy(socket, message.requestId, message.payload);
            return;
          default:
            return;
        }
      });
      socket.on("error", (error) => {
        if (!settled) {
          settled = true;
          reject(error);
        }
      });
      socket.on("close", () => {
        lines.close();
        if (!settled) {
          settled = true;
          reject(new Error("IPC connection closed before hello.ack"));
        }
        if (this.socket === socket) {
          const wasConnected = this.isConnected;
          this.socket = null;
          this.markDisconnected();
          this.scheduleReconnect(wasConnected);
        }
      });
    });
  }

  private async answerProxy(socket: net.Socket, requestId: string, request: ServiceCommandRequest): Promise<void> {
    let result: ServiceCommandResult;
    const handler = this.options.onProxyRequest;
    if (!handler) {
      result = failedCommandResult(request, "service_proxy_user_app", "NOT_IMPLEMENTED", "No proxy handler registered");
    } else {
      try {
        result = await handler(request);
      } catch (error) {
        result = failedCommandResult(request, "service_proxy_user_app", "INTERNAL_ERROR", errorMessage(error));
      }
    }
    if (!socket.destroyed) {
      socket.write(encodeIpcMessage({ ipcVersion: IPC_VERSION, type: "proxy.response", requestId, payload: result }));
    }
  }

  private markDisconnected(): void {
    const wasConnected = this.isConnected;
    this.isConnected = false;
    for (const [requestId, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.resolve(failedCommandResult(entry.request, "service", "SERVICE_UNAVAILABLE", "Connection lost"));
      this.pending.delete(requestId);
    }
    if (wasConnected || !this.closed) {
      this.emitter.emit("state", "disconnected");
    }
  }

  private scheduleReconnect(shouldRetry: boolean): void {
    if (this.closed || !shouldRetry || this.reconnectTimer) {
      return;
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closed) {
        return;
      }
      this.openSocket().catch(() => {
        // the failed attempt's close handler schedules the next retry
        this.scheduleReconnect(true);
      });
    }, this.reconnectMs);
  }
}

function safeUserName(): string | null {
  try {
    return os.userInfo().username;
  } catch {
    return null;
  }
}
