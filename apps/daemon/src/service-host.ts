import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DesktopConfigRepository,
  EncryptedJsonStore,
  HomeAssistantBridgeServer,
  NodeProcessRunner,
  PowerController,
  ServiceIpcServer,
  SystemSensorProvider,
  TelemetryPublisher,
  TypedEmitter,
  applyRendererDraft,
  createDefaultDesktopConfig,
  createLogger,
  createSecretProtector,
  createStubIntegrationAdapter,
  errorMessage,
  listLocalMacAddresses,
  normalizeDesktopConfig,
  parseLogLevel,
  resolveLicenseState,
  resolveMqttRuntimeConfig,
  resolvePowerDryRun,
  resolveServiceIpcEndpoint,
  subscriptionFieldsFromCloud,
  systemClock,
  type IpcConnectionInfo,
} from "@remoterelay/core";
import {
  AuthSessionSyncSchema,
  CONFIG_LIMITS,
  ConfigSyncArgsSchema,
  IntegrationReconcileArgsSchema,
  DEFAULTS,
  ENV_VARS,
  UserAppStateSchema,
  isRecord,
  type AlexaCommandAck,
  type AlexaRuntimeStatus,
  type AuthSessionSync,
  type CloudPlatform,
  type ConfigSyncResult,
  type CredentialsSyncResult,
  type HaPairingRefreshResult,
  type IntegrationReconcileResult,
  type DaemonEvent,
  type DesktopConfig,
  type HaDeviceResponse,
  type HomeAssistantBridgeStatus,
  type IntegrationAdapter,
  type JsonObject,
  type LicenseState,
  type SensorEntry,
  type ServiceCommandRequest,
  type ServiceCommandResult,
  type ServiceHostApi,
  type ServiceStateSnapshot,
  type UserAppProxyHandler,
} from "@remoterelay/shared";
import { AlexaRuntime } from "./alexa-runtime.js";
import { AuditTrail } from "./audit.js";
import { AuthSessionManager } from "./auth-session.js";
import { CommandExecutor } from "./command-executor.js";
import { EventBus } from "./event-bus.js";
import type { ServiceHostOptions } from "./options.js";
import { commandResult, failResult, okResult, toJsonObject } from "./results.js";
import { buildServiceState, disabledHaStatus, subscriptionFieldsOf } from "./state.js";

const DEFAULT_LICENSE_REFRESH_MS = 15 * 60 * 1000;
const DEFAULT_SERVICE_VERSION = "0.1.0";
const IPC_CAPABILITIES = ["service.command", "proxy.user_app", "events"] as const;

function cloudPlatformFor(platform: string): CloudPlatform {
  if (platform === "win32") {
    return "windows";
  }
  return platform === "darwin" ? "macos" : "linux";
}

function parseTokenHashes(raw: unknown): { tokenHashes: string[] } {
  const hashes = isRecord(raw) && Array.isArray(raw["tokenHashes"]) ? raw["tokenHashes"] : [];
  return { tokenHashes: hashes.filter((value): value is string => typeof value === "string") };
}

/** Composition root of the headless service: MQTT pipeline, power, IPC, HA bridge, telemetry, licensing. */
class ServiceHost implements ServiceHostApi {
  private readonly options: ServiceHostOptions;
  private readonly platform: string;
  private readonly clock: NonNullable<ServiceHostOptions["clock"]>;
  private readonly logger: NonNullable<ServiceHostOptions["logger"]>;
  private readonly serviceVersion: string;
  private readonly powerDryRun: boolean;
  private readonly ipcEndpoint: string | null;
  private readonly haPort: number | null;
  private readonly emitter = new TypedEmitter<{ ack: AlexaCommandAck }>();
  private readonly events: EventBus;
  private readonly audit: AuditTrail;
  private readonly configRepo: DesktopConfigRepository;
  private readonly auth: AuthSessionManager;
  private readonly alexa: AlexaRuntime;
  private readonly telemetry: TelemetryPublisher;
  private readonly executor: CommandExecutor;
  private readonly sensors: SystemSensorProvider;
  private readonly adapters: Record<"homekit" | "matter", IntegrationAdapter>;
  private readonly startedAt: string;

  private config: DesktopConfig;
  private ipc: ServiceIpcServer | null = null;
  private haBridge: HomeAssistantBridgeServer | null = null;
  private haError: string | null = null;
  private userAppHandler: UserAppProxyHandler | null = null;
  private userAppCount = 0;
  private lastSensors: SensorEntry[] = [];
  private sensorTimer: NodeJS.Timeout | null = null;
  private licenseTimer: NodeJS.Timeout | null = null;
  private sensorBusy = false;
  private startPromise: Promise<void> | null = null;
  private stopPromise: Promise<void> | null = null;
  private running = false;
  private unsubscribers: Array<() => void> = [];
  private removeIpcSink: (() => void) | null = null;

  constructor(options: ServiceHostOptions) {
    this.options = options;
    const env = options.env ?? {};
    this.platform = options.platform ?? process.platform;
    this.clock = options.clock ?? systemClock;
    this.logger =
      options.logger ?? createLogger({ scope: "daemon", minLevel: parseLogLevel(env[ENV_VARS.LOG_LEVEL]) });
    this.serviceVersion = options.serviceVersion ?? DEFAULT_SERVICE_VERSION;
    this.powerDryRun = options.powerDryRun ?? resolvePowerDryRun(env);
    this.ipcEndpoint =
      options.ipcEndpoint === undefined ? resolveServiceIpcEndpoint(this.platform, env) : options.ipcEndpoint;
    this.haPort = options.haBridgePort === undefined ? DEFAULTS.haBridgePort : options.haBridgePort;
    this.startedAt = this.clock.now().toISOString();

    const dataDir = options.dataDir;
    const runner = options.processRunner ?? new NodeProcessRunner();
    const protector =
      options.secretProtector ?? createSecretProtector({ env, platform: this.platform, dataDir, runner });
    const hostname = options.hostname ?? os.hostname();
    const macAddresses = options.macAddresses ?? listLocalMacAddresses();

    this.events = new EventBus({ clock: this.clock, filePath: path.join(dataDir, "events.json") });
    this.audit = new AuditTrail({ clock: this.clock, filePath: path.join(dataDir, "audit-log.json") });
    this.configRepo = new DesktopConfigRepository({
      filePath: path.join(dataDir, "desktop-config.json"),
      normalize: (raw) => normalizeDesktopConfig(raw, { now: this.clock.now() }),
      createDefault: () => createDefaultDesktopConfig({ now: this.clock.now() }),
    });
    this.config = createDefaultDesktopConfig({ now: this.clock.now() });
    this.unsubscribers.push(
      this.configRepo.onChange((config) => {
        this.config = config;
      }),
    );

    this.auth = new AuthSessionManager({
      filePath: path.join(dataDir, "auth-session.json"),
      protector,
      apiBaseUrl: options.apiBaseUrl,
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      clock: this.clock,
      logger: this.logger,
    });

    const power = new PowerController({
      runner,
      platform: this.platform,
      dryRun: this.powerDryRun,
      logger: this.logger,
    });

    this.alexa = new AlexaRuntime({
      credentialsFile: path.join(dataDir, "alexa-credentials.json"),
      platform: this.platform,
      hostname,
      macAddresses,
      auth: this.auth,
      protector,
      mqttConfig: resolveMqttRuntimeConfig(env),
      ...(options.mqttConnect === undefined ? {} : { mqttConnect: options.mqttConnect }),
      ...(options.alexaMapping === undefined ? {} : { alexaMapping: options.alexaMapping }),
      clock: this.clock,
      logger: this.logger,
      events: this.events,
      audit: this.audit,
      execute: (request) => this.executeCommand(request),
      onAck: (ack) => this.emitter.emit("ack", ack),
      onReady: () => this.onMqttReady(),
    });

    this.telemetry = new TelemetryPublisher({
      publish: (message) => this.alexa.publishTelemetry(message),
      credentials: () => this.alexa.identity(),
      clock: this.clock,
      logger: this.logger,
    });
    this.events.addSink((event) => {
      if (this.alexa.isConnected()) {
        return this.telemetry.publishEvent(event).then(() => undefined);
      }
      return undefined;
    });

    // Custom sensor commands are shell commands taken from config. A standalone service (IPC server
    // enabled, typically SYSTEM) receives that config from a less-privileged user app over IPC, so it
    // must not execute them. Only the embedded host (same process/privileges as the user) runs them.
    this.sensors = new SystemSensorProvider({ runner, clock: this.clock, runCustomCommands: this.ipcEndpoint === null });
    this.adapters = {
      homekit: createStubIntegrationAdapter("homekit", { getConfig: () => this.config }),
      matter: createStubIntegrationAdapter("matter", { getConfig: () => this.config }),
    };

    this.executor = new CommandExecutor({
      platform: this.platform,
      clock: this.clock,
      logger: this.logger,
      power,
      events: this.events,
      audit: this.audit,
      getConfig: () => this.config,
      getLicense: () => this.getLicense(),
      handlers: {
        local: (request, name, args) => this.handleLocal(request, name, args),
        control: (request, name, args) => this.handleControl(request, name, args),
        proxy: (request) => this.proxyToUserApp(request),
      },
      onPowerState: (info) => {
        if (this.alexa.isConnected()) {
          this.events.track(this.telemetry.publishPowerState(info));
        }
      },
    });
  }

  /* ------------------------------ lifecycle ----------------------------- */

  start(): Promise<void> {
    if (this.running) {
      return Promise.resolve();
    }
    if (!this.startPromise) {
      const run = (this.stopPromise ?? Promise.resolve()).then(() => this.doStart());
      this.startPromise = run.finally(() => {
        this.startPromise = null;
      });
    }
    return this.startPromise;
  }

  private async doStart(): Promise<void> {
    await fs.mkdir(this.options.dataDir, { recursive: true });
    this.config = await this.configRepo.load();
    await Promise.all([this.events.load(), this.audit.load(), this.auth.load()]);

    try {
      await this.startIpc();
      await this.startHaBridge();
    } catch (error) {
      await this.teardown();
      throw error;
    }

    this.running = true;
    this.startTimers();
    this.events.emit({
      level: "info",
      type: "SERVICE_STARTED",
      message: "Service started",
      meta: { version: this.serviceVersion, powerDryRun: this.powerDryRun },
    });
    if (this.auth.signedIn) {
      this.events.track(this.reconnectInBackground());
    }
  }

  stop(): Promise<void> {
    if (!this.stopPromise) {
      const run = (async () => {
        if (this.startPromise) {
          await this.startPromise.catch(() => undefined);
        }
        if (this.running) {
          this.events.emit({ level: "info", type: "SERVICE_STOPPED", message: "Service stopping", meta: {} });
        }
        await this.teardown();
        this.running = false;
      })().finally(() => {
        this.stopPromise = null;
      });
      this.stopPromise = run;
    }
    return this.stopPromise;
  }

  private async teardown(): Promise<void> {
    this.clearTimers();
    this.removeIpcSink?.();
    this.removeIpcSink = null;
    const ipc = this.ipc;
    this.ipc = null;
    const bridge = this.haBridge;
    this.haBridge = null;
    await Promise.all([ipc?.stop(), bridge?.stop()]).catch((error: unknown) => {
      this.logger.warn("error while stopping listeners", { message: errorMessage(error) });
    });
    await this.alexa.stop();
    await this.events.drain();
  }

  private startTimers(): void {
    const sensorSeconds =
      this.options.sensorPollSeconds === undefined
        ? CONFIG_LIMITS.defaultSensorPollSeconds
        : this.options.sensorPollSeconds;
    if (sensorSeconds !== null && sensorSeconds > 0) {
      this.sensorTimer = setInterval(() => {
        if (this.sensorBusy) {
          return;
        }
        this.sensorBusy = true;
        this.events.track(
          this.pollSensors().finally(() => {
            this.sensorBusy = false;
          }),
        );
      }, sensorSeconds * 1000);
    }
    const licenseMs = this.options.licenseRefreshMs ?? DEFAULT_LICENSE_REFRESH_MS;
    this.licenseTimer = setInterval(() => {
      this.events.track(this.reconnectInBackground());
    }, licenseMs);
  }

  private clearTimers(): void {
    if (this.sensorTimer) {
      clearInterval(this.sensorTimer);
      this.sensorTimer = null;
    }
    if (this.licenseTimer) {
      clearInterval(this.licenseTimer);
      this.licenseTimer = null;
    }
  }

  /** Refreshes the license and (re)connects MQTT when signed in but not connected. */
  private async reconnectInBackground(): Promise<void> {
    if (!this.auth.signedIn) {
      return;
    }
    await this.refreshLicense();
    if (!this.alexa.isConnected()) {
      await this.alexa.ensure();
    }
  }

  private async startIpc(): Promise<void> {
    if (this.ipcEndpoint === null) {
      return;
    }
    const server = new ServiceIpcServer({
      endpoint: this.ipcEndpoint,
      serviceVersion: this.serviceVersion,
      capabilities: IPC_CAPABILITIES,
      // The origin in an IPC message is self-declared by the client, so it is not trusted:
      // every command that arrives over the pipe/socket runs as "service_ipc". Only in-process
      // callers (embedded desktop, MQTT, HA bridge) can use the other origins.
      onCommand: (request) => this.executeCommand({ ...request, origin: "service_ipc" }),
      logger: this.logger,
    });
    server.onConnectionChange((connections) => this.onIpcConnections(connections));
    await server.start();
    this.ipc = server;
    this.removeIpcSink = this.events.addSink((event) => {
      this.ipc?.broadcastEvent(event);
    });
  }

  private onIpcConnections(connections: IpcConnectionInfo[]): void {
    const count = connections.filter((connection) => connection.role === "user_app").length;
    if (count > this.userAppCount) {
      this.events.emit({ level: "info", type: "USER_APP_CONNECTED", message: "User app connected", meta: {} });
    } else if (count < this.userAppCount) {
      this.events.emit({ level: "info", type: "USER_APP_DISCONNECTED", message: "User app disconnected", meta: {} });
    }
    this.userAppCount = count;
  }

  private async startHaBridge(): Promise<void> {
    if (this.haPort === null) {
      return;
    }
    const bridge = new HomeAssistantBridgeServer({
      host: DEFAULTS.haBridgeHost,
      port: this.haPort,
      executeCommand: (request) => this.executeCommand(request),
      getDevice: () => this.buildHaDevice(),
      tokenStore: new EncryptedJsonStore<{ tokenHashes: string[] }>({
        filePath: path.join(this.options.dataDir, "ha-tokens.json"),
        protector:
          this.options.secretProtector ??
          createSecretProtector({
            env: this.options.env ?? {},
            platform: this.platform,
            dataDir: this.options.dataDir,
            runner: this.options.processRunner ?? new NodeProcessRunner(),
          }),
        parse: parseTokenHashes,
      }),
      clock: this.clock,
      logger: this.logger,
      version: this.serviceVersion,
    });
    try {
      await bridge.start();
      this.haBridge = bridge;
      this.haError = null;
    } catch (error) {
      this.haError = errorMessage(error);
      this.logger.warn("Home Assistant bridge failed to start", { message: this.haError });
    }
  }

  /* ------------------------------ public API ---------------------------- */

  getState(): ServiceStateSnapshot {
    return buildServiceState({
      serviceVersion: this.serviceVersion,
      startedAt: this.startedAt,
      platform: this.platform,
      ipcEndpoint: this.ipcEndpoint,
      userAppConnected: this.userAppHandler !== null || (this.ipc?.hasUserApp() ?? false),
      signedIn: this.auth.signedIn,
      powerDryRun: this.powerDryRun,
      alexa: this.getAlexaStatus(),
      haBridge: this.getHomeAssistantBridgeStatus(),
    });
  }

  getAlexaStatus(): AlexaRuntimeStatus {
    return this.alexa.getStatus();
  }

  getHomeAssistantBridgeStatus(): HomeAssistantBridgeStatus {
    if (this.haBridge) {
      return this.haBridge.status();
    }
    const status = disabledHaStatus(DEFAULTS.haBridgeHost, this.haError);
    return this.haPort === null ? status : { ...status, enabled: true };
  }

  async refreshHomeAssistantPairingCode(): Promise<HomeAssistantBridgeStatus> {
    return this.haBridge ? this.haBridge.refreshPairingCode() : this.getHomeAssistantBridgeStatus();
  }

  async syncAuth(sync: AuthSessionSync): Promise<void> {
    if (sync.session === null) {
      await this.auth.clear();
      await this.alexa.signOut();
      this.events.emit({ level: "info", type: "AUTH_SIGNED_OUT", message: "Cloud session cleared", meta: {} });
      return;
    }
    await this.auth.set(sync.session);
    this.events.emit({ level: "info", type: "AUTH_SIGNED_IN", message: "Cloud session received", meta: {} });
    await this.refreshLicense();
  }

  async applyConfig(config: DesktopConfig): Promise<void> {
    await this.configRepo.update((current) =>
      normalizeDesktopConfig({ ...config, ...subscriptionFieldsOf(current) }, { now: this.clock.now() }),
    );
  }

  ensureAlexaProvisioned(options: { force?: boolean } = {}): Promise<AlexaRuntimeStatus> {
    return this.alexa.ensure(options);
  }

  executeCommand(request: ServiceCommandRequest): Promise<ServiceCommandResult> {
    return this.executor.execute(request);
  }

  attachUserApp(handler: UserAppProxyHandler | null): void {
    this.userAppHandler = handler;
  }

  onEvent(listener: (event: DaemonEvent) => void): () => void {
    return this.events.onEvent(listener);
  }

  onAck(listener: (ack: AlexaCommandAck) => void): () => void {
    return this.emitter.on("ack", listener);
  }

  /* ------------------------------ internals ----------------------------- */

  private getLicense(): LicenseState {
    return resolveLicenseState(
      { ...subscriptionFieldsOf(this.config), isAuthenticated: this.auth.signedIn },
      this.clock.now().getTime(),
    );
  }

  private async refreshLicense(): Promise<void> {
    if (!this.auth.signedIn) {
      return;
    }
    try {
      const license = await this.auth.call((api) => api.getLicense());
      const fields = subscriptionFieldsFromCloud(license, this.clock.now().getTime());
      await this.configRepo.update((current) => ({ ...current, ...fields }));
    } catch (error) {
      this.events.emit({
        level: "warn",
        type: "CLOUD_SYNC_FAILED",
        message: `License refresh failed: ${errorMessage(error)}`,
        meta: {},
      });
    }
  }

  private onMqttReady(): void {
    this.telemetry.resetDedup();
    this.events.track(this.telemetry.publishPowerState(this.executor.getPowerState()));
  }

  private async pollSensors(): Promise<number> {
    const entries = await this.sensors.readAll(this.config);
    this.lastSensors = entries;
    if (!this.alexa.isConnected()) {
      return 0;
    }
    return this.telemetry.publishSensors(entries);
  }

  private buildHaDevice(): Promise<HaDeviceResponse> {
    const config = this.config;
    return Promise.resolve({
      deviceId: this.auth.cloudDeviceId ?? config.cloudDeviceId,
      displayName: config.deviceLabel || this.options.hostname || os.hostname(),
      platform: cloudPlatformFor(this.platform),
      powerState: this.executor.getPowerState(),
      sensors: this.lastSensors,
      sources: config.homeKitSourcesPreview,
      activeSourceId: config.activeSourceId,
    });
  }

  private async proxyToUserApp(request: ServiceCommandRequest): Promise<ServiceCommandResult> {
    const handler = this.userAppHandler;
    if (handler) {
      try {
        return await handler(request);
      } catch (error) {
        return failResult(request, "service_proxy_user_app", "FAILED", "INTERNAL_ERROR", errorMessage(error));
      }
    }
    if (this.ipc?.hasUserApp()) {
      return this.ipc.requestUserApp(request);
    }
    return failResult(
      request,
      "service_proxy_user_app",
      "FAILED",
      "USER_SESSION_UNAVAILABLE",
      "No user session is available to run this command",
    );
  }

  private async handleLocal(
    request: ServiceCommandRequest,
    name: string,
    _args: JsonObject,
  ): Promise<ServiceCommandResult> {
    switch (name) {
      case "media.capture.devices.list":
        return okResult(request, "service", { devices: [] });
      case "telemetry.snapshot.get":
        return okResult(request, "service", toJsonObject({ sensors: this.lastSensors, powerState: this.executor.getPowerState() }));
      case "telemetry.power.publish": {
        const published = this.alexa.isConnected()
          ? await this.telemetry.publishPowerState(this.executor.getPowerState())
          : false;
        return okResult(request, "service", { published });
      }
      case "telemetry.sensor.publish": {
        const published = await this.pollSensors();
        return okResult(request, "service", { published });
      }
      case "integration.alexa.runtime":
        return okResult(request, "service", toJsonObject({ status: this.getAlexaStatus() }));
      case "integration.homeassistant.runtime":
        return okResult(request, "service", toJsonObject({ status: this.getHomeAssistantBridgeStatus() }));
      case "integration.homeassistant.pairing.refresh": {
        const data: HaPairingRefreshResult = { status: await this.refreshHomeAssistantPairingCode() };
        return okResult(request, "service", toJsonObject(data));
      }
      case "integration.homekit.runtime":
        return okResult(request, "service", toJsonObject({ status: await this.adapters.homekit.status() }));
      case "integration.matter.runtime":
        return okResult(request, "service", toJsonObject({ status: await this.adapters.matter.status() }));
      case "integration.homekit.pairing.reset":
        return okResult(request, "service", toJsonObject({ status: await this.adapters.homekit.resetPairing() }));
      case "integration.matter.pairing.reset":
        return okResult(request, "service", toJsonObject({ status: await this.adapters.matter.resetPairing() }));
      case "integration.health.report":
        return okResult(
          request,
          "service",
          toJsonObject({
            alexa: this.getAlexaStatus(),
            homeAssistant: this.getHomeAssistantBridgeStatus(),
            homekit: await this.adapters.homekit.status(),
            matter: await this.adapters.matter.status(),
          }),
        );
      default:
        return failResult(request, "service", "UNSUPPORTED", "NOT_IMPLEMENTED", `Command ${name} is not implemented`);
    }
  }

  private async handleControl(
    request: ServiceCommandRequest,
    name: string,
    args: JsonObject,
  ): Promise<ServiceCommandResult> {
    switch (name) {
      case "config.get":
        return okResult(request, "control_plane", toJsonObject({ config: this.config }));
      case "config.patch": {
        const patch: unknown = isRecord(args["patch"]) ? args["patch"] : args;
        const next = await this.configRepo.update((current) =>
          applyRendererDraft(current, patch, this.clock.now().getTime()),
        );
        return okResult(request, "control_plane", toJsonObject({ config: next }));
      }
      case "config.sync": {
        const parsed = ConfigSyncArgsSchema.safeParse(args);
        if (!parsed.success) {
          return failResult(request, "control_plane", "INVALID", "INVALID_ARGS", parsed.error.issues[0]?.message ?? "config is required");
        }
        await this.applyConfig(normalizeDesktopConfig(parsed.data.config, { now: this.clock.now() }));
        const data: ConfigSyncResult = { config: this.config };
        return okResult(request, "control_plane", toJsonObject(data));
      }
      case "integration.reconcile": {
        const parsed = IntegrationReconcileArgsSchema.safeParse(args);
        if (!parsed.success) {
          return failResult(request, "control_plane", "INVALID", "INVALID_ARGS", parsed.error.issues[0]?.message ?? "Invalid args");
        }
        const status = this.auth.signedIn ? await this.alexa.ensure({ force: parsed.data.force }) : this.getAlexaStatus();
        const data: IntegrationReconcileResult = { alexa: status };
        return okResult(request, "control_plane", toJsonObject(data));
      }
      case "integration.alexa.credentials.sync": {
        const parsed = AuthSessionSyncSchema.safeParse(args);
        if (!parsed.success) {
          return failResult(
            request,
            "control_plane",
            "INVALID",
            "INVALID_ARGS",
            parsed.error.issues[0]?.message ?? "Invalid session payload",
          );
        }
        await this.syncAuth(parsed.data);
        const status = parsed.data.session ? await this.alexa.ensure() : this.getAlexaStatus();
        const data: CredentialsSyncResult = { signedIn: this.auth.signedIn, alexa: status };
        return okResult(request, "control_plane", toJsonObject(data));
      }
      case "integration.alexa.meeting.changed":
        return okResult(request, "control_plane");
      case "service.state.get": {
        const data: ServiceStateSnapshot = this.getState();
        return okResult(request, "control_plane", toJsonObject(data));
      }
      case "userapp.state.update": {
        const parsed = UserAppStateSchema.safeParse(args);
        if (!parsed.success) {
          return failResult(
            request,
            "control_plane",
            "INVALID",
            "INVALID_ARGS",
            parsed.error.issues[0]?.message ?? "Invalid user app state",
          );
        }
        const state = parsed.data;
        if (state.activeSourceId !== this.config.activeSourceId) {
          await this.configRepo.update((current) => ({ ...current, activeSourceId: state.activeSourceId }));
        }
        return okResult(request, "control_plane");
      }
      default:
        return commandResult(request, "control_plane", {
          status: "UNSUPPORTED",
          ok: false,
          errorCode: "NOT_IMPLEMENTED",
          errorMessage: `Command ${name} is not implemented`,
        });
    }
  }
}

export function createServiceHost(options: ServiceHostOptions): ServiceHostApi {
  return new ServiceHost(options);
}

