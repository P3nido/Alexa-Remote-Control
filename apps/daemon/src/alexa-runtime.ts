import {
  CloudApiError,
  EncryptedJsonStore,
  MqttRuntime,
  buildAckFromServiceResult,
  buildAlexaCommandAck,
  decodeAlexaCommand,
  errorMessage,
  mapAlexaCommandToServiceCommand,
  provisionAlexaDevice,
  type MqttConnectFn,
  type MqttRuntimeConfig,
} from "@remoterelay/core";
import {
  AlexaDeviceCredentialsSchema,
  DEFAULTS,
  type AckStatus,
  type AlexaCommandAck,
  type AlexaDeviceCredentials,
  type AlexaMappingOptions,
  type AlexaRuntimeStatus,
  type Clock,
  type Logger,
  type MqttConnectionState,
  type SecretProtector,
  type ServiceCommandRequest,
  type ServiceCommandResult,
  type TelemetryMessage,
} from "@remoterelay/shared";
import { outcomeForStatus, type AuditTrail } from "./audit.js";
import type { AuthSessionManager } from "./auth-session.js";
import type { EventBus } from "./event-bus.js";

export interface AlexaRuntimeOptions {
  credentialsFile: string;
  platform: string;
  hostname: string;
  macAddresses: readonly string[];
  auth: AuthSessionManager;
  protector: SecretProtector;
  mqttConfig: MqttRuntimeConfig;
  mqttConnect?: MqttConnectFn;
  alexaMapping?: AlexaMappingOptions;
  clock: Clock;
  logger: Logger;
  events: EventBus;
  audit: AuditTrail;
  execute: (request: ServiceCommandRequest) => Promise<ServiceCommandResult>;
  onAck: (ack: AlexaCommandAck) => void;
  /** called each time the broker connection becomes ready */
  onReady: () => void;
}

function describeError(error: unknown): string {
  if (error instanceof CloudApiError) {
    return `${error.errorCode}: ${error.message}`;
  }
  return errorMessage(error);
}

/**
 * Owns the Alexa side of the service: credentials, provisioning (with cooldown), the MQTT
 * connection and the decode -> map -> execute -> ack pipeline.
 */
export class AlexaRuntime {
  private readonly options: AlexaRuntimeOptions;
  private readonly store: EncryptedJsonStore<AlexaDeviceCredentials>;
  private credentials: AlexaDeviceCredentials | null = null;
  private runtime: MqttRuntime | null = null;
  private runtimeUnsubscribers: Array<() => void> = [];
  private fallbackState: MqttConnectionState = "idle";
  private lastError: string | null = null;
  private lastFailureAtMs: number | null = null;
  private lastEmittedState: MqttConnectionState | null = null;
  private commandsHandled = 0;
  private lastCommand: AlexaRuntimeStatus["lastCommand"] = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: AlexaRuntimeOptions) {
    this.options = options;
    this.store = new EncryptedJsonStore<AlexaDeviceCredentials>({
      filePath: options.credentialsFile,
      protector: options.protector,
      parse: (raw) => AlexaDeviceCredentialsSchema.parse(raw),
    });
  }

  /** {deviceId, thingName} for ack/telemetry builders. */
  identity(): { deviceId: string; thingName: string } | null {
    return this.credentials ? { deviceId: this.credentials.deviceId, thingName: this.credentials.thingName } : null;
  }

  getStatus(): AlexaRuntimeStatus {
    const creds = this.credentials;
    const signedIn = this.options.auth.signedIn;
    const mqttState: MqttConnectionState = this.runtime
      ? this.runtime.state
      : signedIn
        ? this.fallbackState
        : "disabled";
    return {
      enabled: signedIn,
      provisioned: creds !== null,
      accountLinked: null,
      mqttState,
      deviceId: creds?.deviceId ?? null,
      thingName: creds?.thingName ?? null,
      endpoint: creds?.endpoint ?? null,
      topics: creds ? { ...creds.topics } : null,
      lastConnectedAt: this.runtime?.lastConnectedAt ?? null,
      lastError: this.lastError ?? this.runtime?.lastError ?? null,
      lastProvisionedAt: creds?.lastProvisionedAt ?? null,
      commandsHandled: this.commandsHandled,
      lastCommand: this.lastCommand ? { ...this.lastCommand } : null,
    };
  }

  isConnected(): boolean {
    return this.runtime?.state === "connected";
  }

  /** Provision if needed, then (re)connect MQTT. Calls are serialized. */
  ensure(options: { force?: boolean } = {}): Promise<AlexaRuntimeStatus> {
    const run = this.queue.then(() => this.doEnsure(options.force === true));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Sign-out: stop MQTT and delete stored credentials. */
  signOut(): Promise<void> {
    const run = this.queue.then(async () => {
      await this.stopRuntime();
      this.credentials = null;
      this.lastError = null;
      this.lastFailureAtMs = null;
      this.fallbackState = "idle";
      await this.store.clear();
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Stops the MQTT connection but keeps credentials on disk. */
  async stop(): Promise<void> {
    await this.queue.catch(() => undefined);
    await this.stopRuntime();
  }

  /** Telemetry transport: silently skipped while the broker connection is down. */
  async publishTelemetry(message: TelemetryMessage): Promise<void> {
    const creds = this.credentials;
    const runtime = this.runtime;
    if (!creds || !runtime || runtime.state !== "connected" || creds.topics.telemetry === null) {
      return;
    }
    await runtime.publishJson(creds.topics.telemetry, message);
  }

  private async doEnsure(force: boolean): Promise<AlexaRuntimeStatus> {
    const { auth, clock, events, logger } = this.options;
    const deviceId = auth.cloudDeviceId;
    if (!auth.signedIn || deviceId === null) {
      this.lastError = "NOT_AUTHENTICATED: no cloud session has been synced";
      return this.getStatus();
    }

    if (this.credentials === null) {
      try {
        this.credentials = await this.store.load();
      } catch (error) {
        logger.warn("stored Alexa credentials are unreadable", { message: errorMessage(error) });
        this.credentials = null;
      }
    }
    if (this.credentials !== null && this.credentials.deviceId !== deviceId) {
      await this.stopRuntime();
      this.credentials = null;
      await this.store.clear();
    }

    let credentials = force ? null : this.credentials;
    if (credentials === null) {
      const nowMs = clock.now().getTime();
      if (!force && this.lastFailureAtMs !== null && nowMs - this.lastFailureAtMs < DEFAULTS.provisioningCooldownMs) {
        return this.getStatus();
      }
      events.emit({
        level: "info",
        type: "ALEXA_PROVISIONING_STARTED",
        message: "Provisioning Alexa device credentials",
        meta: { deviceId },
      });
      try {
        credentials = await auth.call((api) =>
          provisionAlexaDevice({
            api,
            deviceId,
            hostname: this.options.hostname,
            platform: this.options.platform,
            macAddresses: this.options.macAddresses,
          }),
        );
        await this.store.save(credentials);
        this.credentials = credentials;
        this.lastError = null;
        this.lastFailureAtMs = null;
        events.emit({
          level: "info",
          type: "ALEXA_PROVISIONING_SUCCEEDED",
          message: "Alexa device credentials provisioned",
          meta: { deviceId, thingName: credentials.thingName },
        });
      } catch (error) {
        this.lastError = describeError(error);
        this.lastFailureAtMs = clock.now().getTime();
        events.emit({
          level: "warn",
          type: "ALEXA_PROVISIONING_FAILED",
          message: this.lastError,
          meta: { deviceId, errorCode: error instanceof CloudApiError ? error.errorCode : "UNKNOWN" },
        });
        return this.getStatus();
      }
    } else if (this.runtime?.state === "connected") {
      return this.getStatus();
    }

    await this.startRuntime(credentials);
    return this.getStatus();
  }

  private async startRuntime(credentials: AlexaDeviceCredentials): Promise<void> {
    await this.stopRuntime();
    const runtime = new MqttRuntime({
      credentials,
      config: this.options.mqttConfig,
      ...(this.options.mqttConnect === undefined ? {} : { connect: this.options.mqttConnect }),
      logger: this.options.logger,
      clock: this.options.clock,
    });
    this.runtime = runtime;
    this.lastEmittedState = null;
    this.runtimeUnsubscribers = [
      runtime.on("state", ({ state, error }) => this.onMqttState(state, error)),
      runtime.on("message", (message) => {
        this.options.events.track(this.handleMessage(credentials, message.topic, message.payload, message.receivedAt));
      }),
    ];
    try {
      await runtime.start();
      this.lastError = null;
    } catch (error) {
      this.lastError = errorMessage(error);
      await this.stopRuntime();
      this.fallbackState = "error";
    }
  }

  private async stopRuntime(): Promise<void> {
    const runtime = this.runtime;
    for (const unsubscribe of this.runtimeUnsubscribers) {
      unsubscribe();
    }
    this.runtimeUnsubscribers = [];
    if (!runtime) {
      return;
    }
    const wasActive = runtime.state !== "idle";
    this.runtime = null;
    this.fallbackState = "idle";
    await runtime.stop();
    if (wasActive) {
      this.options.events.emit({
        level: "info",
        type: "ALEXA_MQTT_CLOSED",
        message: "MQTT connection closed",
        meta: {},
      });
    }
  }

  private onMqttState(state: MqttConnectionState, error: string | null): void {
    if (state === this.lastEmittedState) {
      return;
    }
    this.lastEmittedState = state;
    const { events } = this.options;
    switch (state) {
      case "connected":
        events.emit({ level: "info", type: "ALEXA_MQTT_READY", message: "MQTT connected", meta: {} });
        this.options.onReady();
        break;
      case "offline":
        events.emit({ level: "warn", type: "ALEXA_MQTT_OFFLINE", message: "MQTT connection lost", meta: {} });
        break;
      case "error":
        events.emit({
          level: "error",
          type: error === "MQTT_READY_TIMEOUT" ? "ALEXA_MQTT_READY_TIMEOUT" : "ALEXA_MQTT_ERROR",
          message: error ?? "MQTT error",
          meta: {},
        });
        break;
      default:
        break;
    }
  }

  /** decode -> map -> execute -> ack for one MQTT message. */
  private async handleMessage(
    credentials: AlexaDeviceCredentials,
    topic: string,
    payload: Uint8Array,
    receivedAt: string,
  ): Promise<void> {
    const { clock } = this.options;
    const identity = { deviceId: credentials.deviceId, thingName: credentials.thingName };
    let ack: AlexaCommandAck;

    const decoded = decodeAlexaCommand(payload);
    if (!decoded.ok) {
      ack = buildAlexaCommandAck({
        command: { commandId: decoded.commandId, action: null, correlationToken: null, requestId: null },
        credentials: identity,
        topic,
        receivedAt,
        completedAt: clock.now(),
        status: "INVALID",
        errorCode: decoded.errorCode,
        errorMessage: decoded.errorMessage,
      });
      this.options.events.track(
        this.options.audit.record({
          actor: "alexa",
          action: "decode",
          commandId: decoded.commandId,
          outcome: "failed",
          detail: decoded.errorCode,
        }),
      );
    } else {
      const command = decoded.command;
      const mapping = mapAlexaCommandToServiceCommand(command, this.options.alexaMapping);
      if (mapping.kind === "unsupported") {
        ack = buildAlexaCommandAck({
          command: {
            commandId: command.commandId,
            action: command.action,
            correlationToken: command.correlationToken,
            requestId: command.requestId,
          },
          credentials: identity,
          topic,
          receivedAt,
          completedAt: clock.now(),
          status: mapping.status,
          errorCode: mapping.errorCode,
          errorMessage: mapping.errorMessage,
        });
        this.options.events.track(
          this.options.audit.record({
            actor: "alexa",
            action: command.action,
            commandId: command.commandId,
            outcome: "unsupported",
            detail: mapping.errorCode,
          }),
        );
      } else {
        const result = await this.options.execute({
          commandId: command.commandId,
          commandName: mapping.commandName,
          args: mapping.args,
          origin: "alexa_mqtt",
          requestedAt: receivedAt,
        });
        ack = buildAckFromServiceResult({
          command,
          result,
          credentials: identity,
          topic,
          receivedAt,
          completedAt: clock.now().toISOString(),
        });
      }
    }

    this.record(ack);
    await this.publishAck(credentials, ack);
  }

  private async publishAck(credentials: AlexaDeviceCredentials, ack: AlexaCommandAck): Promise<void> {
    const runtime = this.runtime;
    try {
      if (!runtime) {
        throw new Error("MQTT_NOT_CONNECTED");
      }
      await runtime.publishJson(credentials.topics.ack, ack);
    } catch (error) {
      this.options.logger.warn("failed to publish ack", {
        commandId: ack.commandId,
        message: errorMessage(error),
      });
    }
  }

  private record(ack: AlexaCommandAck): void {
    this.commandsHandled += 1;
    this.lastCommand = {
      commandId: ack.commandId,
      action: ack.action,
      status: ack.status,
      errorCode: ack.errorCode,
      at: ack.completedAt,
    };
    const level = ack.status === "SUCCEEDED" ? "info" : "warn";
    this.options.events.emit({
      level,
      type: "ALEXA_MQTT_COMMAND_RESULT",
      message: `Alexa command ${ack.action ?? "unknown"} ${ack.status}`,
      meta: {
        commandId: ack.commandId,
        action: ack.action,
        status: ack.status satisfies AckStatus,
        errorCode: ack.errorCode,
        outcome: outcomeForStatus(ack.status),
      },
    });
    try {
      this.options.onAck(ack);
    } catch {
      // listener errors never break the pipeline
    }
  }
}
