import { z } from "zod";
import { AlexaRuntimeStatusSchema } from "./alexa-mqtt.js";
import { DesktopConfigSchema } from "./desktop-config.js";
import { JsonObjectSchema } from "./json.js";
import { DaemonEventSchema, HomeAssistantBridgeStatusSchema } from "./domain.js";
import { ServiceCommandRequestSchema, ServiceCommandResultSchema } from "./routing.js";

/**
 * Local service IPC: newline-delimited JSON over a Windows named pipe
 * (\\.\pipe\remoterelay.service.v1) or a unix socket. One JSON object per line, UTF-8.
 * Every message carries ipcVersion: 1. Request/response pairs are correlated by requestId.
 *
 * Flow:
 *   client -> hello                          server -> hello.ack
 *   client -> service.command (requestId)    server -> service.command.result (same requestId)
 *   server -> proxy.request (requestId)      user_app -> proxy.response (same requestId)
 *   server -> event (broadcast to every client)
 *   either -> error (requestId when attributable)
 */

export const IPC_AGENT_ROLES = ["user_app", "cli", "test"] as const;
export type IpcAgentRole = (typeof IPC_AGENT_ROLES)[number];

export const IPC_ERROR_CODES = [
  "invalid_json",
  "invalid_message",
  "unsupported_version",
  "internal_error",
  "timeout",
  "no_user_session",
  "not_ready",
] as const;
export type IpcErrorCode = (typeof IPC_ERROR_CODES)[number];

const V = z.literal(1);

export const IpcHelloSchema = z.object({
  ipcVersion: V,
  type: z.literal("hello"),
  payload: z.object({
    agentId: z.string().min(1).max(120),
    role: z.enum(IPC_AGENT_ROLES),
    pid: z.number().int(),
    platform: z.string(),
    appVersion: z.string(),
    /** OS user of the interactive session, if known */
    sessionUser: z.string().nullable(),
  }),
});

export const IpcHelloAckSchema = z.object({
  ipcVersion: V,
  type: z.literal("hello.ack"),
  payload: z.object({
    transportId: z.string(),
    serviceVersion: z.string(),
    capabilities: z.array(z.string()),
  }),
});

export const IpcServiceCommandSchema = z.object({
  ipcVersion: V,
  type: z.literal("service.command"),
  requestId: z.string().min(1),
  payload: ServiceCommandRequestSchema,
});

export const IpcServiceCommandResultSchema = z.object({
  ipcVersion: V,
  type: z.literal("service.command.result"),
  requestId: z.string().min(1),
  payload: ServiceCommandResultSchema,
});

export const IpcProxyRequestSchema = z.object({
  ipcVersion: V,
  type: z.literal("proxy.request"),
  requestId: z.string().min(1),
  payload: ServiceCommandRequestSchema,
});

export const IpcProxyResponseSchema = z.object({
  ipcVersion: V,
  type: z.literal("proxy.response"),
  requestId: z.string().min(1),
  payload: ServiceCommandResultSchema,
});

export const IpcEventSchema = z.object({
  ipcVersion: V,
  type: z.literal("event"),
  payload: DaemonEventSchema,
});

export const IpcErrorSchema = z.object({
  ipcVersion: V,
  type: z.literal("error"),
  requestId: z.string().optional(),
  payload: z.object({
    errorCode: z.enum(IPC_ERROR_CODES),
    message: z.string(),
  }),
});

export const IpcMessageSchema = z.discriminatedUnion("type", [
  IpcHelloSchema,
  IpcHelloAckSchema,
  IpcServiceCommandSchema,
  IpcServiceCommandResultSchema,
  IpcProxyRequestSchema,
  IpcProxyResponseSchema,
  IpcEventSchema,
  IpcErrorSchema,
]);
export type IpcMessage = z.infer<typeof IpcMessageSchema>;
export type IpcMessageType = IpcMessage["type"];
export type IpcMessageOf<T extends IpcMessageType> = Extract<IpcMessage, { type: T }>;

/* ------------------------------------------------------------------ */
/* Control-plane payloads (args/data of CONTROL_PLANE_COMMANDS)         */
/* ------------------------------------------------------------------ */

/**
 * args of `integration.alexa.credentials.sync`: the user app hands its cloud session to the
 * service so the SYSTEM service can provision + refresh without a logged-in user.
 * `null` session = signed out -> service stops MQTT and clears credentials.
 */
export const AuthSessionSyncSchema = z.object({
  session: z
    .object({
      apiBaseUrl: z.string().min(1),
      accessToken: z.string().min(1),
      refreshToken: z.string(),
      expiresAt: z.string(),
      userEmail: z.string(),
      cloudDeviceId: z.string().min(1),
    })
    .nullable(),
});
export type AuthSessionSync = z.infer<typeof AuthSessionSyncSchema>;

/** data of `service.state.get` */
export const ServiceStateSnapshotSchema = z.object({
  serviceVersion: z.string(),
  startedAt: z.string(),
  platform: z.string(),
  ipcEndpoint: z.string().nullable(),
  userAppConnected: z.boolean(),
  signedIn: z.boolean(),
  powerDryRun: z.boolean(),
  alexa: AlexaRuntimeStatusSchema,
  haBridge: HomeAssistantBridgeStatusSchema,
});
export type ServiceStateSnapshot = z.infer<typeof ServiceStateSnapshotSchema>;

/** args of `userapp.state.update` */
export const UserAppStateSchema = z.object({
  agentId: z.string(),
  signedIn: z.boolean(),
  userEmail: z.string().nullable(),
  activeSourceId: z.number().int().positive(),
});
export type UserAppState = z.infer<typeof UserAppStateSchema>;

/* ------------------------------------------------------------------ */
/* Control-plane args/data for the commands the user app sends over IPC  */
/* (both the daemon handlers and the desktop ServiceConnection use these) */
/* ------------------------------------------------------------------ */

/** args of `config.sync`: the user app's full desktop config. The service re-normalizes it and keeps its own subscription fields. */
export const ConfigSyncArgsSchema = z.object({ config: JsonObjectSchema });
export type ConfigSyncArgs = z.infer<typeof ConfigSyncArgsSchema>;
/** data of `config.sync` and `config.get` */
export const ConfigSyncResultSchema = z.object({ config: DesktopConfigSchema });
export type ConfigSyncResult = z.infer<typeof ConfigSyncResultSchema>;

/** args of `integration.reconcile`: provision (if needed) and (re)connect Alexa MQTT. */
export const IntegrationReconcileArgsSchema = z.object({ force: z.boolean().default(false) });
export type IntegrationReconcileArgs = z.infer<typeof IntegrationReconcileArgsSchema>;
/** data of `integration.reconcile` */
export const IntegrationReconcileResultSchema = z.object({ alexa: AlexaRuntimeStatusSchema });
export type IntegrationReconcileResult = z.infer<typeof IntegrationReconcileResultSchema>;

/** data of `integration.alexa.credentials.sync` (args = AuthSessionSyncSchema) */
export const CredentialsSyncResultSchema = z.object({ signedIn: z.boolean(), alexa: AlexaRuntimeStatusSchema });
export type CredentialsSyncResult = z.infer<typeof CredentialsSyncResultSchema>;

/** args of `integration.homeassistant.pairing.refresh` and `service.state.get` (no arguments) */
export const EmptyArgsSchema = z.object({});
/** data of `integration.homeassistant.pairing.refresh` (also `integration.homeassistant.runtime`) */
export const HaPairingRefreshResultSchema = z.object({ status: HomeAssistantBridgeStatusSchema });
export type HaPairingRefreshResult = z.infer<typeof HaPairingRefreshResultSchema>;

/** data of `service.state.get` is `ServiceStateSnapshotSchema` (top level, not wrapped). */
export const ServiceStateGetResultSchema = ServiceStateSnapshotSchema;