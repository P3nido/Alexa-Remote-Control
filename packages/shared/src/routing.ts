import { z } from "zod";
import { JsonObjectSchema } from "./json.js";
import {
  AckStatusSchema,
  ExecutionResultSchema,
  PowerStateInfoSchema,
  RtcSessionResultSchema,
  SnapshotResultSchema,
} from "./alexa-mqtt.js";
import { PowerActionSchema, ShortcutAppTypeSchema } from "./desktop-config.js";

/* ------------------------------------------------------------------ */
/* Routing tables (who executes an internal service command)           */
/* ------------------------------------------------------------------ */

export const SERVICE_ROUTES = {
  SERVICE: "service",
  SERVICE_PROXY_USER_APP: "service_proxy_user_app",
  CONTROL_PLANE: "control_plane",
  UNSUPPORTED: "unsupported",
} as const;
export type ServiceRoute = (typeof SERVICE_ROUTES)[keyof typeof SERVICE_ROUTES];
export const ServiceRouteSchema = z.enum(["service", "service_proxy_user_app", "control_plane", "unsupported"]);

/** Executed by the SYSTEM service itself (survives logoff). */
export const SERVICE_OWNED_COMMANDS = [
  "integration.homekit.runtime",
  "integration.homekit.pairing.reset",
  "integration.matter.runtime",
  "integration.matter.pairing.reset",
  "integration.alexa.runtime",
  "integration.homeassistant.runtime",
  "integration.homeassistant.pairing.refresh",
  "power.off",
  "power.shutdown",
  "power.hibernate",
  "power.suspend",
  "media.capture.devices.list",
  "telemetry.snapshot.get",
  "telemetry.power.publish",
  "telemetry.sensor.publish",
  "integration.health.report",
] as const;

/** Need the interactive desktop session: forwarded to the connected user app. */
export const USER_APP_PROXY_COMMANDS = [
  "meeting.presence.get",
  "source.catalog.get",
  "source.selection.get",
  "source.selection.set",
  "remote.key.execute",
  "power.session.execute",
  "media.camera.snapshot",
  "media.camera.capture.set",
  "media.camera.rtc_session.offer",
  "media.camera.stream",
  "media.screen.snapshot",
  "media.screen.capture.set",
  "media.screen.rtc_session.offer",
  "media.screen.stream",
  "mcp.screenshot",
  "ui.session.command",
  "ui.app.launch",
  "ui.browser.navigate",
] as const;

/** Any command starting with one of these prefixes is also proxied to the user app. */
export const USER_APP_PROXY_PREFIXES = ["source.", "media.camera.", "media.screen.", "mcp.", "ui."] as const;

/** Configuration/state sync between service and user app; the service is the source of truth. */
export const CONTROL_PLANE_COMMANDS = [
  "config.patch",
  "config.get",
  "config.sync",
  "integration.reconcile",
  "integration.alexa.credentials.sync",
  "integration.alexa.meeting.changed",
  "service.state.get",
  "userapp.state.update",
] as const;

/** A powered-off PC cannot receive MQTT: waking must come from another LAN device (WoL). */
export const UNSUPPORTED_POWER_ON_COMMANDS = ["power.on", "power.wake"] as const;
export const UNSUPPORTED_COMMAND_PREFIXES = ["wol."] as const;

export const ROUTING_REASON_CODES = [
  "UNKNOWN_COMMAND",
  "POWER_ON_REQUIRES_EXTERNAL_SENDER",
  "SERVICE_SOURCE_OF_TRUTH",
  "SYSTEM_SERVICE_OWNED",
  "USER_SESSION_REQUIRED",
  "USER_SESSION_OR_TCC_REQUIRED",
] as const;
export type RoutingReasonCode = (typeof ROUTING_REASON_CODES)[number];

export interface RoutingDecision {
  route: ServiceRoute;
  owner: "system_service" | "shared";
  sessionRequired: boolean;
  /** normalized (trimmed, lower-cased) command name */
  commandName: string;
  reasonCode: RoutingReasonCode;
}

/* ------------------------------------------------------------------ */
/* Service command request / result                                    */
/* ------------------------------------------------------------------ */

export const COMMAND_ORIGINS = [
  "alexa_mqtt",
  "desktop_ui",
  "home_assistant",
  "homekit",
  "matter",
  "service_ipc",
  "test",
] as const;
export type CommandOrigin = (typeof COMMAND_ORIGINS)[number];

export const ServiceCommandRequestSchema = z.object({
  commandId: z.string().min(1).max(160),
  commandName: z.string().min(1).max(120),
  args: JsonObjectSchema,
  origin: z.enum(COMMAND_ORIGINS),
  requestedAt: z.string(),
});
export type ServiceCommandRequest = z.infer<typeof ServiceCommandRequestSchema>;

export const ServiceCommandResultSchema = z.object({
  commandId: z.string(),
  commandName: z.string(),
  ok: z.boolean(),
  route: ServiceRouteSchema,
  /** maps 1:1 onto the Alexa ack status */
  status: AckStatusSchema,
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  execution: ExecutionResultSchema.nullable(),
  data: JsonObjectSchema.nullable(),
  snapshot: SnapshotResultSchema.nullable(),
  rtcSession: RtcSessionResultSchema.nullable(),
  powerState: PowerStateInfoSchema.nullable(),
});
export type ServiceCommandResult = z.infer<typeof ServiceCommandResultSchema>;

/* ------------------------------------------------------------------ */
/* Argument schemas for the internal commands the rebuild implements   */
/* ------------------------------------------------------------------ */

export const PowerOffArgsSchema = z.object({
  force: z.boolean().default(false),
  /** true when the request came from an authenticated service-owned channel (Alexa MQTT, HA bridge) */
  serviceOwnedAuthorized: z.boolean().default(false),
  /** overrides the configured power_toggle systemPowerAction */
  mode: PowerActionSchema.optional(),
});
export type PowerOffArgs = z.infer<typeof PowerOffArgsSchema>;

export const SourceSelectionSetArgsSchema = z.object({ sourceId: z.number().int().positive() });
export type SourceSelectionSetArgs = z.infer<typeof SourceSelectionSetArgsSchema>;

export const RemoteKeyExecuteArgsSchema = z.object({
  keyId: z.string().min(1),
  sourceId: z.number().int().positive().optional(),
});
export type RemoteKeyExecuteArgs = z.infer<typeof RemoteKeyExecuteArgsSchema>;

export const AppLaunchArgsSchema = z.union([
  z.object({ shortcutId: z.string().min(1) }),
  z.object({ type: ShortcutAppTypeSchema, target: z.string().min(1) }),
]);
export type AppLaunchArgs = z.infer<typeof AppLaunchArgsSchema>;

export const MediaSnapshotArgsSchema = z.object({ cameraId: z.string().min(1) });
export type MediaSnapshotArgs = z.infer<typeof MediaSnapshotArgsSchema>;

export const MediaCaptureSetArgsSchema = z.object({ cameraId: z.string().min(1), enabled: z.boolean() });
export type MediaCaptureSetArgs = z.infer<typeof MediaCaptureSetArgsSchema>;

export const MediaRtcOfferArgsSchema = z.object({
  cameraId: z.string().min(1),
  sessionId: z.string().min(1),
  offer: z.object({ format: z.literal("SDP"), value: z.string().min(1) }),
});
export type MediaRtcOfferArgs = z.infer<typeof MediaRtcOfferArgsSchema>;

/** Lookup used by the daemon executor to validate args before running a command. */
export const SERVICE_COMMAND_ARG_SCHEMAS: Readonly<Record<string, z.ZodTypeAny>> = {
  "power.off": PowerOffArgsSchema,
  "power.shutdown": PowerOffArgsSchema,
  "power.hibernate": PowerOffArgsSchema,
  "power.suspend": PowerOffArgsSchema,
  "source.selection.set": SourceSelectionSetArgsSchema,
  "remote.key.execute": RemoteKeyExecuteArgsSchema,
  "ui.app.launch": AppLaunchArgsSchema,
  "media.camera.snapshot": MediaSnapshotArgsSchema,
  "media.screen.snapshot": MediaSnapshotArgsSchema,
  "media.camera.capture.set": MediaCaptureSetArgsSchema,
  "media.screen.capture.set": MediaCaptureSetArgsSchema,
  "media.camera.rtc_session.offer": MediaRtcOfferArgsSchema,
  "media.screen.rtc_session.offer": MediaRtcOfferArgsSchema,
};
