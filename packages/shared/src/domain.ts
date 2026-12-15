import { z } from "zod";
import { JsonObjectSchema } from "./json.js";
import { LogLevelSchema } from "./alexa-mqtt.js";

/* Shared domain/status models used by desktop IPC and service IPC. */

/** Local daemon event (UI event log, `daemon:event`). Also the source for daemon_event telemetry. */
export const DaemonEventSchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  level: LogLevelSchema,
  /** SCREAMING_SNAKE type, e.g. ALEXA_MQTT_READY, ALEXA_MQTT_COMMAND_RESULT, AUTH_DEVICE_CODE_ISSUED */
  type: z.string(),
  message: z.string(),
  meta: JsonObjectSchema,
});
export type DaemonEvent = z.infer<typeof DaemonEventSchema>;

/** Well-known local event types beyond TELEMETRY_EVENT_TYPES. */
export const LOCAL_EVENT_TYPES = [
  "SERVICE_STARTED",
  "SERVICE_STOPPED",
  "USER_APP_CONNECTED",
  "USER_APP_DISCONNECTED",
  "ALEXA_PROVISIONING_STARTED",
  "ALEXA_PROVISIONING_SUCCEEDED",
  "ALEXA_PROVISIONING_FAILED",
  "AUTH_DEVICE_CODE_ISSUED",
  "AUTH_SIGNED_IN",
  "AUTH_SIGNED_OUT",
  "CLOUD_SYNC_FAILED",
  "POWER_ACTION_DRY_RUN",
  "POWER_ACTION_EXECUTED",
  "HA_BRIDGE_PAIRED",
] as const;

export const AUDIT_ACTORS = ["alexa", "desktop", "home_assistant", "homekit", "matter", "system"] as const;
export const AUDIT_OUTCOMES = ["succeeded", "failed", "rejected", "unsupported"] as const;
export const AuditEntrySchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  actor: z.enum(AUDIT_ACTORS),
  action: z.string(),
  commandId: z.string().nullable(),
  outcome: z.enum(AUDIT_OUTCOMES),
  detail: z.string(),
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

export const MeetingPresenceSchema = z.object({
  available: z.boolean(),
  inMeeting: z.boolean().nullable(),
  meetingName: z.string().nullable(),
  /** e.g. "teams", "zoom", "google_meet", "browser_extension" */
  source: z.string().nullable(),
  updatedAt: z.string(),
});
export type MeetingPresence = z.infer<typeof MeetingPresenceSchema>;

export const INTEGRATION_NAMES = ["alexa", "homekit", "matter", "homeassistant"] as const;
export type IntegrationName = (typeof INTEGRATION_NAMES)[number];

export const INTEGRATION_STATES = ["disabled", "stub", "starting", "running", "error", "plan_blocked"] as const;
export type IntegrationState = (typeof INTEGRATION_STATES)[number];

export const IntegrationStatusSchema = z.object({
  integration: z.enum(INTEGRATION_NAMES),
  state: z.enum(INTEGRATION_STATES),
  message: z.string(),
  pairing: z
    .object({
      setupCode: z.string().nullable(),
      setupUri: z.string().nullable(),
      paired: z.boolean(),
    })
    .nullable(),
  details: JsonObjectSchema,
});
export type IntegrationStatus = z.infer<typeof IntegrationStatusSchema>;

export const HomeAssistantBridgeStatusSchema = z.object({
  enabled: z.boolean(),
  listening: z.boolean(),
  host: z.string(),
  port: z.number().int().nullable(),
  pairingCode: z.string().nullable(),
  pairingCodeExpiresAt: z.string().nullable(),
  pairedClients: z.number().int().nonnegative(),
  lastCommandAt: z.string().nullable(),
  lastError: z.string().nullable(),
});
export type HomeAssistantBridgeStatus = z.infer<typeof HomeAssistantBridgeStatusSchema>;

export const CAPTURE_DEVICE_KINDS = ["video", "audio", "screen"] as const;
export const CaptureDeviceSchema = z.object({
  id: z.string(),
  label: z.string(),
  kind: z.enum(CAPTURE_DEVICE_KINDS),
  isDefault: z.boolean(),
});
export type CaptureDevice = z.infer<typeof CaptureDeviceSchema>;

export const PERMISSION_STATES = ["granted", "denied", "not-determined", "restricted", "unknown"] as const;
export type PermissionState = (typeof PERMISSION_STATES)[number];
export const CapturePermissionsStatusSchema = z.object({
  camera: z.enum(PERMISSION_STATES),
  microphone: z.enum(PERMISSION_STATES),
  screen: z.enum(PERMISSION_STATES),
});
export type CapturePermissionsStatus = z.infer<typeof CapturePermissionsStatusSchema>;

const LiveCaptureChannelSchema = z.object({
  active: z.boolean(),
  sessionId: z.string().nullable(),
  since: z.string().nullable(),
  captureEnabled: z.boolean(),
});
export const LiveCaptureStateSchema = z.object({
  webcam: LiveCaptureChannelSchema,
  screen: LiveCaptureChannelSchema,
});
export type LiveCaptureState = z.infer<typeof LiveCaptureStateSchema>;

export const APP_UPDATE_STATUSES = [
  "idle",
  "disabled",
  "checking",
  "available",
  "not_available",
  "downloading",
  "downloaded",
  "error",
] as const;
export const AppUpdateStateSchema = z.object({
  status: z.enum(APP_UPDATE_STATUSES),
  currentVersion: z.string(),
  availableVersion: z.string().nullable(),
  progressPercent: z.number().nullable(),
  error: z.string().nullable(),
  checkedAt: z.string().nullable(),
});
export type AppUpdateState = z.infer<typeof AppUpdateStateSchema>;

export const SERVICE_MODES = ["external_service", "embedded", "unavailable"] as const;
export type ServiceMode = (typeof SERVICE_MODES)[number];

export const ServiceConnectionStateSchema = z.object({
  state: z.enum(["connected", "connecting", "disconnected", "embedded"]),
  mode: z.enum(SERVICE_MODES),
  endpoint: z.string().nullable(),
  since: z.string(),
  lastError: z.string().nullable(),
});
export type ServiceConnectionState = z.infer<typeof ServiceConnectionStateSchema>;

export const RuntimeInfoSchema = z.object({
  appVersion: z.string(),
  platform: z.string(),
  arch: z.string(),
  hostname: z.string(),
  electronVersion: z.string().nullable(),
  nodeVersion: z.string(),
  dataDir: z.string(),
  apiBaseUrl: z.string(),
  serviceMode: z.enum(SERVICE_MODES),
  ipcEndpoint: z.string().nullable(),
  powerDryRun: z.boolean(),
});
export type RuntimeInfo = z.infer<typeof RuntimeInfoSchema>;

export const CLOUD_SYNC_STATES = ["idle", "syncing", "ok", "error", "offline", "signed_out"] as const;
export const CloudSyncStatusSchema = z.object({
  state: z.enum(CLOUD_SYNC_STATES),
  lastSyncedAt: z.string().nullable(),
  lastError: z.string().nullable(),
  pendingOutbox: z.number().int().nonnegative(),
});
export type CloudSyncStatus = z.infer<typeof CloudSyncStatusSchema>;
