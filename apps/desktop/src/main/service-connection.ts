import {
  AuthSessionSyncSchema,
  HaPairingRefreshResultSchema,
  IntegrationReconcileResultSchema,
  JsonObjectSchema,
  ServiceStateGetResultSchema,
  type AlexaRuntimeStatus,
  type ConfigSyncArgs,
  type IntegrationReconcileArgs,
  type AuthSessionSync,
  type Clock,
  type DaemonEvent,
  type DesktopConfig,
  type ExecutionResult,
  type HomeAssistantBridgeStatus,
  type IpcAgentRole,
  type JsonObject,
  type Logger,
  type PowerAction,
  type ServiceCommandRequest,
  type ServiceCommandResult,
  type ServiceConnectionState,
  type ServiceHostApi,
  type UserAppProxyHandler,
} from "@remoterelay/shared";
import { ServiceIpcClient, TypedEmitter, createId, errorMessage, silentLogger, systemClock } from "@remoterelay/core";

/** What the desktop controller needs from the service, regardless of IPC or embedded transport. */
export interface ServiceConnection {
  start(): Promise<ServiceConnectionState>;
  stop(): Promise<void>;
  getState(): ServiceConnectionState;
  onStateChange(listener: (state: ServiceConnectionState) => void): () => void;
  onEvent(listener: (event: DaemonEvent) => void): () => void;
  executeCommand(request: ServiceCommandRequest): Promise<ServiceCommandResult>;
  syncAuth(sync: AuthSessionSync): Promise<void>;
  applyConfig(config: DesktopConfig): Promise<void>;
  ensureAlexaProvisioned(options?: { force?: boolean }): Promise<AlexaRuntimeStatus>;
  getAlexaStatus(): Promise<AlexaRuntimeStatus>;
  getHomeAssistantBridgeStatus(): Promise<HomeAssistantBridgeStatus>;
  refreshHomeAssistantPairingCode(): Promise<HomeAssistantBridgeStatus>;
}

/** The subset of ServiceIpcClient used here (injectable for tests). */
export interface IpcClientLike {
  readonly connected: boolean;
  connect(): Promise<void>;
  close(): Promise<void>;
  sendCommand(request: ServiceCommandRequest, timeoutMs?: number): Promise<ServiceCommandResult>;
  onEvent(listener: (event: DaemonEvent) => void): () => void;
  onStateChange(listener: (state: "connected" | "connecting" | "disconnected") => void): () => void;
}

export interface IpcClientFactoryOptions {
  endpoint: string;
  agentId: string;
  role: IpcAgentRole;
  appVersion: string;
  onProxyRequest: UserAppProxyHandler;
  logger: Logger;
}

export interface CreateServiceConnectionOptions {
  endpoint: string;
  agentId: string;
  appVersion: string;
  onProxyRequest: UserAppProxyHandler;
  /** false (REMOTERELAY_EMBEDDED_SERVICE=0) disables the in-process fallback. */
  embeddedEnabled: boolean;
  /** Builds the in-process service host; called only when IPC is unavailable. */
  createEmbeddedHost?: () => ServiceHostApi;
  createIpcClient?: (options: IpcClientFactoryOptions) => IpcClientLike;
  clock?: Clock;
  logger?: Logger;
}

/** Executes a system power action through the service, which stays dry-run unless configured otherwise. */
export async function requestPowerViaService(
  service: Pick<ServiceConnection, "executeCommand">,
  action: PowerAction,
  now: Date = new Date(),
): Promise<ExecutionResult> {
  const result = await service.executeCommand({
    commandId: createId("desk"),
    commandName: "power.off",
    args: { force: false, serviceOwnedAuthorized: false, mode: action },
    origin: "desktop_ui",
    requestedAt: now.toISOString(),
  });
  return (
    result.execution ?? {
      status: result.ok ? "completed" : "failed",
      exitCode: null,
      stdout: "",
      stderr: result.errorMessage ?? "",
    }
  );
}

function toJsonObject(value: unknown): JsonObject {
  return JsonObjectSchema.parse(JSON.parse(JSON.stringify(value)));
}

export function createServiceConnection(options: CreateServiceConnectionOptions): ServiceConnection {
  const clock = options.clock ?? systemClock;
  const logger = options.logger ?? silentLogger;
  const emitter = new TypedEmitter<{ state: ServiceConnectionState; event: DaemonEvent }>();
  const makeClient = options.createIpcClient ?? ((o: IpcClientFactoryOptions): IpcClientLike => new ServiceIpcClient(o));

  let state: ServiceConnectionState = {
    state: "connecting",
    mode: "unavailable",
    endpoint: options.endpoint,
    since: clock.now().toISOString(),
    lastError: null,
  };
  let client: IpcClientLike | null = null;
  let host: ServiceHostApi | null = null;
  const disposers: Array<() => void> = [];

  const setState = (patch: Partial<ServiceConnectionState>): void => {
    state = { ...state, ...patch, since: clock.now().toISOString() };
    emitter.emit("state", { ...state });
  };

  const ipcCommand = async (commandName: string, args: JsonObject): Promise<ServiceCommandResult> => {
    if (!client) {
      throw new Error("SERVICE_UNAVAILABLE: no service connection");
    }
    const result = await client.sendCommand({
      commandId: createId("desk"),
      commandName,
      args,
      origin: "desktop_ui",
      requestedAt: clock.now().toISOString(),
    });
    if (!result.ok) {
      throw new Error(`${result.errorCode ?? "SERVICE_ERROR"}: ${result.errorMessage ?? commandName}`);
    }
    return result;
  };

  /** Validates a control-plane result's `data` with the shared schema both sides agree on. */
  const readData = <T>(
    commandName: string,
    data: JsonObject | null,
    schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } },
  ): T => {
    const parsed = schema.safeParse(data);
    if (!parsed.success) {
      throw new Error(`SERVICE_BAD_RESPONSE: unexpected ${commandName} payload`);
    }
    return parsed.data;
  };

  const startEmbedded = async (cause: string | null): Promise<ServiceConnectionState> => {
    if (!options.embeddedEnabled || !options.createEmbeddedHost) {
      setState({ state: "disconnected", mode: "unavailable", endpoint: options.endpoint, lastError: cause });
      return state;
    }
    try {
      const embedded = options.createEmbeddedHost();
      disposers.push(embedded.onEvent((event) => emitter.emit("event", event)));
      embedded.attachUserApp(options.onProxyRequest);
      await embedded.start();
      host = embedded;
      setState({ state: "embedded", mode: "embedded", endpoint: null, lastError: null });
    } catch (error) {
      logger.error("Embedded service failed to start", { message: errorMessage(error) });
      setState({ state: "disconnected", mode: "unavailable", endpoint: null, lastError: errorMessage(error) });
    }
    return state;
  };

  const requireHost = (): ServiceHostApi => {
    if (!host) {
      throw new Error("SERVICE_UNAVAILABLE: embedded service is not running");
    }
    return host;
  };

  return {
    async start() {
      setState({ state: "connecting", mode: "unavailable", endpoint: options.endpoint, lastError: null });
      const candidate = makeClient({
        endpoint: options.endpoint,
        agentId: options.agentId,
        role: "user_app",
        appVersion: options.appVersion,
        onProxyRequest: options.onProxyRequest,
        logger,
      });
      try {
        await candidate.connect();
      } catch (error) {
        const cause = errorMessage(error);
        logger.info("External service not reachable", { message: cause });
        await candidate.close().catch(() => undefined);
        return startEmbedded(cause);
      }
      client = candidate;
      disposers.push(candidate.onEvent((event) => emitter.emit("event", event)));
      disposers.push(
        candidate.onStateChange((next) => {
          setState({ state: next, mode: "external_service", endpoint: options.endpoint, lastError: null });
        }),
      );
      setState({ state: "connected", mode: "external_service", endpoint: options.endpoint, lastError: null });
      return state;
    },

    async stop() {
      for (const dispose of disposers.splice(0)) {
        dispose();
      }
      if (client) {
        await client.close().catch(() => undefined);
        client = null;
      }
      if (host) {
        host.attachUserApp(null);
        await host.stop().catch((error: unknown) => logger.warn("Embedded stop failed", { message: errorMessage(error) }));
        host = null;
      }
      setState({ state: "disconnected", mode: "unavailable", lastError: null });
    },

    getState: () => ({ ...state }),
    onStateChange: (listener) => emitter.on("state", listener),
    onEvent: (listener) => emitter.on("event", listener),

    async executeCommand(request) {
      if (host) {
        return host.executeCommand(request);
      }
      if (!client) {
        throw new Error("SERVICE_UNAVAILABLE: no service connection");
      }
      return client.sendCommand(request);
    },

    async syncAuth(sync) {
      if (host) {
        await host.syncAuth(sync);
        if (sync.session !== null) {
          // Same as the IPC path ("integration.alexa.credentials.sync" ensures right after the sync):
          // provision and connect right after sign-in instead of waiting for the next background tick.
          await host.ensureAlexaProvisioned().catch(() => undefined);
        }
        return;
      }
      // args = AuthSessionSyncSchema; data (CredentialsSyncResultSchema) is not needed here.
      await ipcCommand("integration.alexa.credentials.sync", toJsonObject(AuthSessionSyncSchema.parse(sync)));
    },

    async applyConfig(config) {
      if (host) {
        await host.applyConfig(config);
        return;
      }
      const args: ConfigSyncArgs = { config: toJsonObject(config) };
      await ipcCommand("config.sync", toJsonObject(args));
    },

    async ensureAlexaProvisioned(opts) {
      if (host) {
        return host.ensureAlexaProvisioned(opts);
      }
      const args: IntegrationReconcileArgs = { force: opts?.force ?? false };
      const result = await ipcCommand("integration.reconcile", args);
      return readData("integration.reconcile", result.data, IntegrationReconcileResultSchema).alexa;
    },

    async getAlexaStatus() {
      if (host) {
        return host.getAlexaStatus();
      }
      const result = await ipcCommand("service.state.get", {});
      return readData("service.state.get", result.data, ServiceStateGetResultSchema).alexa;
    },

    async getHomeAssistantBridgeStatus() {
      if (host) {
        return host.getHomeAssistantBridgeStatus();
      }
      const result = await ipcCommand("service.state.get", {});
      return readData("service.state.get", result.data, ServiceStateGetResultSchema).haBridge;
    },

    async refreshHomeAssistantPairingCode() {
      if (host) {
        return requireHost().refreshHomeAssistantPairingCode();
      }
      const result = await ipcCommand("integration.homeassistant.pairing.refresh", {});
      return readData("integration.homeassistant.pairing.refresh", result.data, HaPairingRefreshResultSchema).status;
    },
  };
}
