import type {
  AccountLinking,
  AlexaCommandAck,
  Clock,
  DeviceAlexaIntegration,
  DevPublishCommandRequest,
  DevPublishCommandResponse,
  Logger,
  ProvisionFinalizeRequest,
  ProvisionFinalizeResponse,
  ProvisionIntentRequest,
  ProvisionIntentResponse,
  TelemetryMessage,
} from "@remoterelay/shared";
import { AlexaCommandAckSchema, TelemetryMessageSchema } from "@remoterelay/shared";
import type { MockBroker, DeviceMessage } from "./broker.js";
import type { MockCa } from "./ca.js";
import { MockCloudError } from "./errors.js";
import type { MockStore, RejectedMessage, UserRecord } from "./store.js";
import { createId, errorMessage, randomToken, safeEqual, silentLogger, topicsForThing } from "./util.js";

interface AckWaiter {
  deviceId: string;
  commandId: string;
  resolve: (ack: AlexaCommandAck) => void;
}

export interface CloudAppOptions {
  store: MockStore;
  ca: MockCa;
  clock: Clock;
  getHttpUrl: () => string;
  getMqttUrl: () => string;
  logger?: Logger;
}

const POLICY_NAME = "rr-mock-device-policy";

/** Business logic shared by the HTTP routes and the in-process handle. */
export class CloudApp {
  readonly store: MockStore;
  private readonly ca: MockCa;
  private readonly clock: Clock;
  private readonly getHttpUrl: () => string;
  private readonly getMqttUrl: () => string;
  private readonly logger: Logger;
  private broker: MockBroker | null = null;
  private readonly waiters = new Set<AckWaiter>();

  constructor(options: CloudAppOptions) {
    this.store = options.store;
    this.ca = options.ca;
    this.clock = options.clock;
    this.getHttpUrl = options.getHttpUrl;
    this.getMqttUrl = options.getMqttUrl;
    this.logger = options.logger ?? silentLogger;
  }

  attachBroker(broker: MockBroker): void {
    this.broker = broker;
  }

  get httpUrl(): string {
    return this.getHttpUrl();
  }

  get caPem(): string {
    return this.ca.certificatePem;
  }

  get mqttUrl(): string {
    return this.getMqttUrl();
  }

  private requireBroker(): MockBroker {
    if (!this.broker) {
      throw new MockCloudError(503, "broker_unavailable", "MQTT broker is not running");
    }
    return this.broker;
  }

  /* ------------------------------- alexa ------------------------------- */

  accountLinking(user: UserRecord): AccountLinking {
    return { linked: true, linkedAt: user.createdAt, skillEnabled: true, region: "local" };
  }

  deviceIntegration(user: UserRecord, deviceId: string): DeviceAlexaIntegration {
    this.store.getDevice(user, deviceId); // 404 when unknown
    const creds = this.store.getCredentials(deviceId);
    if (!creds) {
      return { deviceId, provisioned: false, iotCore: null, lastProvisionedAt: null, mqtt: null };
    }
    return {
      deviceId,
      provisioned: true,
      iotCore: {
        thingName: creds.thingName,
        certificateId: creds.certificateId,
        policyName: creds.policyName,
        attachedAt: creds.attachedAt,
      },
      lastProvisionedAt: creds.lastProvisionedAt,
      mqtt: { endpoint: this.mqttUrl, topics: topicsForThing(creds.thingName) },
    };
  }

  private assertCanProvision(user: UserRecord, deviceId: string): void {
    const device = this.store.getDevice(user, deviceId);
    if (!this.store.effectivePlan(user).paidActive) {
      throw new MockCloudError(403, "PLAN_REQUIRED", "A paid plan is required to provision Alexa devices");
    }
    if (!device.isActive) {
      throw new MockCloudError(403, "DEVICE_DISABLED_BY_PLAN", "This device is outside the active device window of the plan");
    }
  }

  createProvisionIntent(user: UserRecord, deviceId: string, request: ProvisionIntentRequest): ProvisionIntentResponse {
    this.assertCanProvision(user, deviceId);
    const intent = this.store.createIntent({
      deviceId,
      ownerEmail: user.email,
      normalizedMac: request.normalizedMac,
      hostFingerprint: request.hostFingerprint,
      idempotencyKey: request.idempotencyKey,
    });
    return {
      intentId: intent.intentId,
      nonce: intent.nonce,
      expiresAt: new Date(intent.expiresAtMs).toISOString(),
    };
  }

  finalizeProvisionIntent(
    user: UserRecord,
    deviceId: string,
    intentId: string,
    request: ProvisionFinalizeRequest,
  ): ProvisionFinalizeResponse {
    this.assertCanProvision(user, deviceId);
    const intent = this.store.getIntent(intentId);
    if (!intent || intent.deviceId !== deviceId || intent.ownerEmail !== user.email) {
      throw new MockCloudError(404, "intent_not_found", "Unknown provision intent");
    }
    if (intent.result) {
      if (intent.finalizeKey === request.idempotencyKey) {
        return intent.result; // idempotent replay
      }
      throw new MockCloudError(409, "intent_already_finalized", "Provision intent was already finalized");
    }
    if (intent.expiresAtMs <= this.clock.now().getTime()) {
      throw new MockCloudError(400, "intent_expired", "Provision intent expired");
    }
    if (!safeEqual(intent.nonce, request.nonce)) {
      throw new MockCloudError(400, "invalid_nonce", "Nonce does not match the provision intent");
    }

    const now = this.clock.now();
    const { certificatePem, serialHex } = this.ca.signCsr(request.csrPem, now);
    const thingName = `rr-thing-${deviceId}`;
    const clientId = `rr-${deviceId}`;
    const password = randomToken(24);
    const certificateId = serialHex;
    const certificateArn = `arn:mock:iot:local:cert/${certificateId}`;
    const nowIso = now.toISOString();
    this.store.saveCredentials({
      deviceId,
      thingName,
      clientId,
      username: clientId,
      password,
      certificateId,
      certificateArn,
      policyName: POLICY_NAME,
      attachedAt: nowIso,
      lastProvisionedAt: nowIso,
    });
    // a re-provisioned device gets a new password: drop the old session
    this.broker?.disconnectClient(clientId);

    const result: ProvisionFinalizeResponse = {
      deviceId,
      certificate: { certificatePem, certificateArn, caPem: this.ca.certificatePem },
      mqtt: { endpoint: this.mqttUrl, clientId, username: clientId, password, topics: topicsForThing(thingName) },
      iotCore: { thingName, certificateId, policyName: POLICY_NAME, attachedAt: nowIso },
      lastProvisionedAt: nowIso,
    };
    intent.result = result;
    intent.finalizeKey = request.idempotencyKey;
    return result;
  }

  removeDevice(user: UserRecord, deviceId: string): void {
    const creds = this.store.deleteDevice(user, deviceId);
    if (creds) {
      this.broker?.disconnectClient(creds.clientId);
    }
  }

  /* --------------------------- commands and acks --------------------------- */

  async publishCommand(deviceId: string, command: DevPublishCommandRequest): Promise<DevPublishCommandResponse> {
    if (!this.store.hasDevice(deviceId)) {
      throw new MockCloudError(404, "device_not_found", `Unknown device ${deviceId}`);
    }
    const creds = this.store.getCredentials(deviceId);
    if (!creds) {
      throw new MockCloudError(409, "DEVICE_NOT_PROVISIONED", "Device has no Alexa credentials yet");
    }
    const commandId = command.commandId && command.commandId.trim() !== "" ? command.commandId : createId("cmd");
    const wire = { ...command, commandId, sentAt: command.sentAt ?? this.clock.now().toISOString() };
    const topic = topicsForThing(creds.thingName).command;
    await this.requireBroker().publish(topic, JSON.stringify(wire), 1);
    return { commandId, topic };
  }

  handleDeviceMessage(message: DeviceMessage): void {
    const receivedAt = this.clock.now().toISOString();
    const reject = (reason: string): void => {
      const entry: RejectedMessage = {
        kind: message.kind,
        topic: message.topic,
        receivedAt,
        reason,
        payload: message.payload.toString("utf8").slice(0, 2048),
      };
      this.store.recordRejected(message.deviceId, entry);
      this.logger.warn(`rejected ${message.kind} from ${message.thingName}: ${reason}`);
    };
    let raw: unknown;
    try {
      raw = JSON.parse(message.payload.toString("utf8")) as unknown;
    } catch (error) {
      reject(`invalid JSON: ${errorMessage(error)}`);
      return;
    }
    if (message.kind === "ack") {
      const parsed = AlexaCommandAckSchema.safeParse(raw);
      if (!parsed.success) {
        reject(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
        return;
      }
      this.store.recordAck(message.deviceId, parsed.data);
      for (const waiter of [...this.waiters]) {
        if (waiter.deviceId === message.deviceId && waiter.commandId === parsed.data.commandId) {
          this.waiters.delete(waiter);
          waiter.resolve(parsed.data);
        }
      }
      return;
    }
    const parsed = TelemetryMessageSchema.safeParse(raw);
    if (!parsed.success) {
      reject(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
      return;
    }
    this.store.recordTelemetry(message.deviceId, parsed.data);
  }

  waitForAck(deviceId: string, commandId: string, timeoutMs = 10_000): Promise<AlexaCommandAck> {
    const existing = this.store.listAcks(deviceId, commandId)[0];
    if (existing) {
      return Promise.resolve(existing);
    }
    return new Promise<AlexaCommandAck>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(waiter);
        reject(new Error(`Timed out after ${timeoutMs} ms waiting for ack of ${commandId}`));
      }, timeoutMs);
      const waiter: AckWaiter = {
        deviceId,
        commandId,
        resolve: (ack) => {
          clearTimeout(timer);
          resolve(ack);
        },
      };
      this.waiters.add(waiter);
    });
  }

  listTelemetry(deviceId: string): TelemetryMessage[] {
    return this.store.listTelemetry(deviceId);
  }
}
