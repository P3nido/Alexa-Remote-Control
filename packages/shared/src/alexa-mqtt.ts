import { z } from "zod";
import { JsonObjectSchema, type JsonObject } from "./json.js";

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

/** Whitelist of actions the cloud may send on the device `command` topic. */
export const ALEXA_ACTIONS = [
  "power.turn_on",
  "power.turn_off",
  "remote.key",
  "shortcut.run",
  "source.select",
  "camera.snapshot",
  "camera.capture.set",
  "camera.rtc_session.offer",
] as const;
export type AlexaAction = (typeof ALEXA_ACTIONS)[number];
export const AlexaActionSchema = z.enum(ALEXA_ACTIONS);

/** Error codes produced by the command decoder (core/alexa decodeAlexaCommand). */
export const ALEXA_DECODE_ERROR_CODES = [
  "EMPTY_PAYLOAD",
  "INVALID_JSON",
  "INVALID_PAYLOAD",
  "INVALID_COMMAND_ID",
  "UNSUPPORTED_ACTION",
  "INVALID_REMOTE_KEY",
  "INVALID_SHORTCUT",
  "INVALID_SOURCE",
  "INVALID_CAMERA_RTC_SESSION",
  "INVALID_CAMERA_CAPTURE_SET",
] as const;
export type AlexaDecodeErrorCode = (typeof ALEXA_DECODE_ERROR_CODES)[number];

/** Default camera id when an RTC offer omits cameraId. */
export const DEFAULT_ALEXA_CAMERA_ID = "computer_webcam";
/** Camera ids that map to the screen namespace (media.screen.*); anything else -> media.camera.*. */
export const SCREEN_CAMERA_IDS = ["computer_screen"] as const;

/* ------------------------------------------------------------------ */
/* Wire command (what the cloud publishes). Loose on purpose: the      */
/* decoder in core sanitizes it into AlexaCommand.                     */
/* ------------------------------------------------------------------ */

export const AlexaCommandWireSchema = z
  .object({
    commandId: z.string(),
    action: z.string(),
    sentAt: z.string().optional(),
    correlationToken: z.string().optional(),
    requestId: z.string().optional(),
    requestedBy: z.string().optional(),
    keyId: z.string().optional(),
    shortcutId: z.string().optional(),
    sourceId: z.union([z.number(), z.string()]).optional(),
    payload: z.record(z.unknown()).optional(),
  })
  .passthrough();
export type AlexaCommandWire = z.infer<typeof AlexaCommandWireSchema>;

/* ------------------------------------------------------------------ */
/* Decoded (sanitized) command                                         */
/* ------------------------------------------------------------------ */

export const RtcOfferPayloadSchema = z.object({
  cameraId: z.string().min(1),
  sessionId: z.string().min(1),
  offer: z.object({ format: z.literal("SDP"), value: z.string().min(1) }),
});
export type RtcOfferPayload = z.infer<typeof RtcOfferPayloadSchema>;

export const CameraCaptureSetPayloadSchema = z.object({
  cameraId: z.string().min(1),
  enabled: z.boolean(),
});
export type CameraCaptureSetPayload = z.infer<typeof CameraCaptureSetPayloadSchema>;

const AlexaCommandBaseSchema = z.object({
  schemaVersion: z.literal(1),
  commandId: z.string().min(1),
  sentAt: z.string().nullable(),
  correlationToken: z.string().nullable(),
  requestId: z.string().nullable(),
  requestedBy: z.string().nullable(),
  keyId: z.string().nullable(),
  shortcutId: z.string().nullable(),
  sourceId: z.number().int().positive().nullable(),
});

/**
 * Discriminated on `action`. Variant-specific fields are non-null where the decoder requires them.
 * payload: sanitized JsonObject for generic actions; typed payload for camera.capture.set / rtc offer.
 */
export const AlexaCommandSchema = z.discriminatedUnion("action", [
  AlexaCommandBaseSchema.extend({ action: z.literal("power.turn_on"), payload: JsonObjectSchema }),
  AlexaCommandBaseSchema.extend({ action: z.literal("power.turn_off"), payload: JsonObjectSchema }),
  AlexaCommandBaseSchema.extend({
    action: z.literal("remote.key"),
    keyId: z.string().min(1),
    payload: JsonObjectSchema,
  }),
  AlexaCommandBaseSchema.extend({
    action: z.literal("shortcut.run"),
    shortcutId: z.string().min(1),
    payload: JsonObjectSchema,
  }),
  AlexaCommandBaseSchema.extend({
    action: z.literal("source.select"),
    sourceId: z.number().int().positive(),
    payload: JsonObjectSchema,
  }),
  AlexaCommandBaseSchema.extend({ action: z.literal("camera.snapshot"), payload: JsonObjectSchema }),
  AlexaCommandBaseSchema.extend({
    action: z.literal("camera.capture.set"),
    payload: CameraCaptureSetPayloadSchema,
  }),
  AlexaCommandBaseSchema.extend({
    action: z.literal("camera.rtc_session.offer"),
    payload: RtcOfferPayloadSchema,
  }),
]);
export type AlexaCommand = z.infer<typeof AlexaCommandSchema>;

export type AlexaDecodeResult =
  | { ok: true; command: AlexaCommand }
  | { ok: false; errorCode: AlexaDecodeErrorCode; errorMessage: string; commandId: string | null };

/* ------------------------------------------------------------------ */
/* Ack                                                                 */
/* ------------------------------------------------------------------ */

export const ACK_STATUSES = ["SUCCEEDED", "FAILED", "REJECTED", "UNSUPPORTED", "INVALID"] as const;
export type AckStatus = (typeof ACK_STATUSES)[number];
export const AckStatusSchema = z.enum(ACK_STATUSES);

/** Well-known ack error codes (in addition to ALEXA_DECODE_ERROR_CODES). errorCode stays a free string. */
export const ACK_ERROR_CODES = [
  "NOT_IMPLEMENTED",
  "POWER_ON_REQUIRES_EXTERNAL_SENDER",
  "USER_SESSION_UNAVAILABLE",
  "PLAN_REQUIRED",
  "SOURCE_NOT_FOUND",
  "SHORTCUT_NOT_FOUND",
  "CAMERA_UNAVAILABLE",
  "EXECUTION_FAILED",
  "TIMEOUT",
  "INTERNAL_ERROR",
] as const;
export type AckErrorCode = (typeof ACK_ERROR_CODES)[number];

/** Result of running something (process, key press, app launch). Shared by ack + service IPC. */
export const EXECUTION_STATUSES = ["completed", "failed", "dry_run", "timeout", "skipped", "UNKNOWN"] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];
export const ExecutionResultSchema = z.object({
  status: z.enum(EXECUTION_STATUSES),
  exitCode: z.number().int().nullable(),
  stdout: z.string(),
  stderr: z.string(),
});
export type ExecutionResult = z.infer<typeof ExecutionResultSchema>;

export const AckExecutionResultSchema = z.object({
  executionStatus: z.string(),
  exitCode: z.number().int().nullable(),
  stdout: z.string(),
  stderr: z.string(),
});
export type AckExecutionResult = z.infer<typeof AckExecutionResultSchema>;

export const SnapshotResultSchema = z.object({
  cameraId: z.string().nullable(),
  mimeType: z.string(),
  encoding: z.string(),
  imageBase64: z.string(),
  byteLength: z.number().int().nullable(),
  capturedAt: z.string().nullable(),
});
export type SnapshotResult = z.infer<typeof SnapshotResultSchema>;

export const RtcAnswerSchema = z.object({ format: z.literal("SDP"), value: z.string() });
export type RtcAnswer = z.infer<typeof RtcAnswerSchema>;

export const RtcSessionResultSchema = z.object({
  sessionId: z.string().nullable(),
  generatedAt: z.string().nullable(),
  answer: RtcAnswerSchema.nullable(),
});
export type RtcSessionResult = z.infer<typeof RtcSessionResultSchema>;

export const POWER_STATES = ["on", "off"] as const;
export type PowerState = (typeof POWER_STATES)[number];
export const PowerStateInfoSchema = z.object({
  state: z.enum(POWER_STATES),
  updatedAt: z.string().nullable(),
  reason: z.string().nullable(),
});
export type PowerStateInfo = z.infer<typeof PowerStateInfoSchema>;

export const AlexaCommandAckSchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal("command_ack"),
  commandId: z.string().nullable(),
  action: z.string().nullable(),
  deviceId: z.string().nullable(),
  thingName: z.string().nullable(),
  topic: z.string().nullable(),
  receivedAt: z.string(),
  completedAt: z.string(),
  status: AckStatusSchema,
  correlationToken: z.string().nullable(),
  requestId: z.string().nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  result: AckExecutionResultSchema,
  snapshot: SnapshotResultSchema.nullable(),
  rtcSession: RtcSessionResultSchema.nullable(),
  powerState: PowerStateInfoSchema.nullable(),
});
export type AlexaCommandAck = z.infer<typeof AlexaCommandAckSchema>;

/* ------------------------------------------------------------------ */
/* Telemetry (published on the device `telemetry` topic)               */
/* ------------------------------------------------------------------ */

export const TELEMETRY_EVENT_TYPES = [
  "ALEXA_MQTT_READY",
  "ALEXA_MQTT_OFFLINE",
  "ALEXA_MQTT_CLOSED",
  "ALEXA_MQTT_ERROR",
  "ALEXA_MQTT_READY_TIMEOUT",
  "ALEXA_MQTT_COMMAND_RESULT",
  "ALEXA_ACTIVE_SOURCE_CHANGED",
  "CAMERA_CAPTURE_SWITCH_CHANGED",
  "POWER_STATE_CHANGED",
] as const;
export type TelemetryEventType = (typeof TELEMETRY_EVENT_TYPES)[number];

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
export const LogLevelSchema = z.enum(LOG_LEVELS);

export const SENSOR_TYPES = ["binary", "number", "camera", "doorbell"] as const;
export type SensorType = (typeof SENSOR_TYPES)[number];

export const SensorEntrySchema = z.object({
  sensorId: z.string().min(1),
  sensorType: z.enum(SENSOR_TYPES),
  source: z.enum(["predefined", "custom"]),
  available: z.boolean(),
  value: z.union([z.number(), z.boolean(), z.null()]),
  unit: z.string().optional(),
  meetingTitle: z.string().optional(),
  lastUpdatedAt: z.string(),
});
export type SensorEntry = z.infer<typeof SensorEntrySchema>;

const TelemetryBaseSchema = z.object({
  schemaVersion: z.literal(1),
  deviceId: z.string().nullable(),
  thingName: z.string().nullable(),
  emittedAt: z.string(),
});

export const DaemonTelemetryEventSchema = TelemetryBaseSchema.extend({
  kind: z.literal("daemon_event"),
  event: z.object({
    level: LogLevelSchema,
    type: z.string(),
    message: z.string(),
    meta: JsonObjectSchema,
  }),
});
export type DaemonTelemetryEvent = z.infer<typeof DaemonTelemetryEventSchema>;

export const SensorSnapshotTelemetrySchema = TelemetryBaseSchema.extend({
  kind: z.literal("sensor_snapshot"),
  sensors: z.array(SensorEntrySchema),
});
export type SensorSnapshotTelemetry = z.infer<typeof SensorSnapshotTelemetrySchema>;

export const PowerStateTelemetrySchema = TelemetryBaseSchema.extend({
  kind: z.literal("power_state"),
  powerState: PowerStateInfoSchema,
});
export type PowerStateTelemetry = z.infer<typeof PowerStateTelemetrySchema>;

export const TelemetryMessageSchema = z.discriminatedUnion("kind", [
  DaemonTelemetryEventSchema,
  SensorSnapshotTelemetrySchema,
  PowerStateTelemetrySchema,
]);
export type TelemetryMessage = z.infer<typeof TelemetryMessageSchema>;

/* ------------------------------------------------------------------ */
/* Device credentials (result of provisioning; stored encrypted)       */
/* ------------------------------------------------------------------ */

export const MqttTopicsSchema = z.object({
  command: z.string().min(1),
  ack: z.string().min(1),
  telemetry: z.string().min(1).nullable(),
});
export type MqttTopics = z.infer<typeof MqttTopicsSchema>;

/**
 * endpoint is a full URL: `mqtts://host:8883` (mTLS, production-like) or
 * `mqtt://127.0.0.1:1884` / `ws://...` (mock cloud). username/password are only
 * issued by the mock cloud for plain-TCP dev brokers.
 */
export const AlexaDeviceCredentialsSchema = z.object({
  schemaVersion: z.literal(1),
  deviceId: z.string().min(1),
  thingName: z.string().min(1),
  certificateId: z.string().min(1),
  certificateArn: z.string().nullable(),
  policyName: z.string().min(1),
  certificatePem: z.string().min(1),
  privateKeyPem: z.string().min(1),
  caPem: z.string().nullable(),
  endpoint: z.string().min(1),
  clientId: z.string().min(1),
  username: z.string().nullable(),
  password: z.string().nullable(),
  topics: MqttTopicsSchema,
  attachedAt: z.string().nullable(),
  lastProvisionedAt: z.string().nullable(),
});
export type AlexaDeviceCredentials = z.infer<typeof AlexaDeviceCredentialsSchema>;

/* ------------------------------------------------------------------ */
/* Alexa action -> internal service command mapping                    */
/* ------------------------------------------------------------------ */

/**
 * Output of core/alexa `mapAlexaCommandToServiceCommand`.
 * Note: in the service-owned runtime, power.turn_on is unsupported
 * (POWER_ON_REQUIRES_EXTERNAL_SENDER) and remote.key / shortcut.run are NOT_IMPLEMENTED.
 * That is the default; an opt-in `extendedRouting` flag maps
 * remote.key -> remote.key.execute and shortcut.run -> ui.app.launch (user-app proxy).
 */
export type AlexaCommandMapping =
  | { kind: "service_command"; commandName: string; args: JsonObject }
  | {
      kind: "unsupported";
      status: "UNSUPPORTED";
      errorCode: "NOT_IMPLEMENTED" | "POWER_ON_REQUIRES_EXTERNAL_SENDER";
      errorMessage: string;
    };

export interface AlexaMappingOptions {
  /** Default false. When true remote.key/shortcut.run are routed to the user app. */
  extendedRouting?: boolean;
}

/* ------------------------------------------------------------------ */
/* Runtime status (desktop:getAlexaStatus, service.state.get)          */
/* ------------------------------------------------------------------ */

export const MQTT_CONNECTION_STATES = [
  "disabled",
  "idle",
  "connecting",
  "connected",
  "reconnecting",
  "offline",
  "error",
] as const;
export type MqttConnectionState = (typeof MQTT_CONNECTION_STATES)[number];

export const AlexaRuntimeStatusSchema = z.object({
  enabled: z.boolean(),
  provisioned: z.boolean(),
  accountLinked: z.boolean().nullable(),
  mqttState: z.enum(MQTT_CONNECTION_STATES),
  deviceId: z.string().nullable(),
  thingName: z.string().nullable(),
  endpoint: z.string().nullable(),
  topics: MqttTopicsSchema.nullable(),
  lastConnectedAt: z.string().nullable(),
  lastError: z.string().nullable(),
  lastProvisionedAt: z.string().nullable(),
  commandsHandled: z.number().int().nonnegative(),
  lastCommand: z
    .object({
      commandId: z.string().nullable(),
      action: z.string().nullable(),
      status: AckStatusSchema,
      errorCode: z.string().nullable(),
      at: z.string(),
    })
    .nullable(),
});
export type AlexaRuntimeStatus = z.infer<typeof AlexaRuntimeStatusSchema>;
