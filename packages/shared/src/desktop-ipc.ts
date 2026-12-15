import { z } from "zod";
import type { ActionResult } from "./result.js";
import { JsonObjectSchema, type JsonObject } from "./json.js";
import type { AlexaRuntimeStatus, ExecutionResult } from "./alexa-mqtt.js";
import {
  DesktopConfigDraftSchema,
  PowerActionSchema,
  RemoteActionTypeSchema,
  CloudPlatformSchema,
  type DesktopConfig,
} from "./desktop-config.js";
import type { LicenseState } from "./licensing.js";
import type {
  AppUpdateState,
  AuditEntry,
  CaptureDevice,
  CapturePermissionsStatus,
  CloudSyncStatus,
  DaemonEvent,
  HomeAssistantBridgeStatus,
  IntegrationStatus,
  LiveCaptureState,
  MeetingPresence,
  RuntimeInfo,
  ServiceConnectionState,
} from "./domain.js";

/**
 * Electron renderer <-> main contract.
 * Preload exposes `window.remoteRelayDesktop` (RemoteRelayDesktopApi). Every invoke method
 * maps to ipcRenderer.invoke(DESKTOP_INVOKE_CHANNELS[method], ...args). 48 invoke methods.
 */

export const DESKTOP_INVOKE_CHANNELS = {
  // auth / legal
  authSignIn: "desktop:authSignIn",
  authStart: "desktop:authStart",
  authCancel: "desktop:authCancel",
  authSignOut: "desktop:authSignOut",
  acceptLegalTerms: "desktop:acceptLegalTerms",
  // config
  getBootstrapSnapshot: "desktop:getBootstrapSnapshot",
  getConfig: "desktop:getConfig",
  saveConfig: "desktop:saveConfig",
  resetConfigAndPairing: "desktop:resetConfigAndPairing",
  syncCurrentComputerMacs: "desktop:syncCurrentComputerMacs",
  // cloud
  getCloudSyncStatus: "desktop:getCloudSyncStatus",
  refreshCloudState: "desktop:refreshCloudState",
  upsertCloudDevice: "desktop:upsertCloudDevice",
  deleteCloudDevice: "desktop:deleteCloudDevice",
  // remote / shortcuts
  runShortcutApp: "desktop:runShortcutApp",
  triggerRemoteKey: "desktop:triggerRemoteKey",
  testRemoteBinding: "desktop:testRemoteBinding",
  resetRemoteBindingsToDefault: "desktop:resetRemoteBindingsToDefault",
  pickAppTarget: "desktop:pickAppTarget",
  // integrations
  getAlexaStatus: "desktop:getAlexaStatus",
  getHomeKitStatus: "desktop:getHomeKitStatus",
  getMatterStatus: "desktop:getMatterStatus",
  getHomeAssistantBridgeStatus: "desktop:getHomeAssistantBridgeStatus",
  refreshHomeAssistantPairingCode: "desktop:refreshHomeAssistantPairingCode",
  resetHomeKitPairingData: "desktop:resetHomeKitPairingData",
  resetMatterPairingData: "desktop:resetMatterPairingData",
  getHomeKitScreenOptions: "desktop:getHomeKitScreenOptions",
  // capture / camera
  getCapturePermissionsStatus: "desktop:getCapturePermissionsStatus",
  requestCapturePermission: "desktop:requestCapturePermission",
  getServiceCaptureDevices: "desktop:getServiceCaptureDevices",
  getLiveCaptureState: "desktop:getLiveCaptureState",
  checkWindowsWebcamMultiInput: "desktop:checkWindowsWebcamMultiInput",
  openWindowsCameraSettings: "desktop:openWindowsCameraSettings",
  prepareAlexaRtcScreenCapture: "desktop:prepareAlexaRtcScreenCapture",
  // diagnostics
  getRuntimeInfo: "desktop:getRuntimeInfo",
  getDaemonEventHistory: "desktop:getDaemonEventHistory",
  getAuditTrail: "desktop:getAuditTrail",
  clearAuditTrail: "desktop:clearAuditTrail",
  getMeetingPresence: "desktop:getMeetingPresence",
  openMeetingStore: "desktop:openMeetingStore",
  // updates
  getAppUpdateState: "desktop:getAppUpdateState",
  checkForAppUpdate: "desktop:checkForAppUpdate",
  downloadAppUpdate: "desktop:downloadAppUpdate",
  installDownloadedAppUpdate: "desktop:installDownloadedAppUpdate",
  // billing / legal / links
  openSubscriptionManagement: "desktop:openSubscriptionManagement",
  openPricingPlans: "desktop:openPricingPlans",
  openMobileAppStore: "desktop:openMobileAppStore",
  openLegalCenter: "desktop:openLegalCenter",
} as const;
export type DesktopInvokeMethod = keyof typeof DESKTOP_INVOKE_CHANNELS;
export const DESKTOP_INVOKE_METHODS = Object.keys(DESKTOP_INVOKE_CHANNELS) as DesktopInvokeMethod[];

/** main -> renderer push events (webContents.send). Subscribed via `on<Name>(handler) => unsubscribe`. */
export const DESKTOP_EVENT_CHANNELS = {
  daemonEvent: "daemon:event",
  serviceConnectionStateChanged: "desktop:serviceConnectionStateChanged",
  appUpdateStateChanged: "desktop:appUpdateStateChanged",
  auditTrailChanged: "desktop:auditTrailChanged",
  liveCaptureStateChanged: "desktop:liveCaptureStateChanged",
  meetingPresenceChanged: "desktop:meetingPresenceChanged",
  homeKitTalkbackAudioMessage: "desktop:homeKitTalkbackAudioMessage",
  alexaRtcSessionCommand: "desktop:alexaRtcSessionCommand",
} as const;
export type DesktopEventName = keyof typeof DESKTOP_EVENT_CHANNELS;

/** renderer -> main fire-and-forget (ipcRenderer.send). */
export const DESKTOP_SEND_CHANNELS = {
  submitAlexaRtcSessionCommandResult: "desktop:alexaRtcSessionCommandResult",
  emitAlexaRtcDiagnosticEvent: "desktop:emitAlexaRtcDiagnosticEvent",
} as const;
export type DesktopSendName = keyof typeof DESKTOP_SEND_CHANNELS;

/* ------------------------------------------------------------------ */
/* Payload schemas (main validates renderer input with these)           */
/* ------------------------------------------------------------------ */

export const AuthSignInPayloadSchema = z.object({
  email: z.string().email().max(160),
  password: z.string().min(1).max(256),
});
export type AuthSignInPayload = z.infer<typeof AuthSignInPayloadSchema>;

export const AuthStartPayloadSchema = z.object({ mode: z.enum(["device_code", "browser"]).default("device_code") }).partial();
export type AuthStartPayload = z.infer<typeof AuthStartPayloadSchema>;

export const AcceptLegalTermsPayloadSchema = z.object({ version: z.string().min(1).max(40) });
export type AcceptLegalTermsPayload = z.infer<typeof AcceptLegalTermsPayloadSchema>;

export const UpdateRequestPayloadSchema = z.object({ manual: z.boolean() }).partial();
export type UpdateRequestPayload = z.infer<typeof UpdateRequestPayloadSchema>;

export const RefreshCloudStatePayloadSchema = z.object({ reason: z.string().max(80) }).partial();
export type RefreshCloudStatePayload = z.infer<typeof RefreshCloudStatePayloadSchema>;

export const UpsertCloudDevicePayloadSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  displayName: z.string().min(1).max(80),
  platform: CloudPlatformSchema.optional(),
  macAddresses: z.array(z.string()).max(32).optional(),
  isActive: z.boolean().optional(),
});
export type UpsertCloudDevicePayload = z.infer<typeof UpsertCloudDevicePayloadSchema>;

export const DeleteCloudDevicePayloadSchema = z.object({ id: z.string().min(1).max(120) });
export type DeleteCloudDevicePayload = z.infer<typeof DeleteCloudDevicePayloadSchema>;

export const TestRemoteBindingPayloadSchema = z.object({
  actionType: RemoteActionTypeSchema,
  payload: z.string().max(300),
  systemPowerAction: PowerActionSchema.optional(),
  keyId: z.string().max(120).optional(),
});
export type TestRemoteBindingPayload = z.infer<typeof TestRemoteBindingPayloadSchema>;

export const RefreshHaPairingPayloadSchema = z.object({ integrationName: z.literal("homeassistant") });
export type RefreshHaPairingPayload = z.infer<typeof RefreshHaPairingPayloadSchema>;

export const RequestCapturePermissionPayloadSchema = z.object({ kind: z.enum(["camera", "microphone", "screen"]) });
export type RequestCapturePermissionPayload = z.infer<typeof RequestCapturePermissionPayloadSchema>;

export const WebcamMultiInputPayloadSchema = z.object({ deviceId: z.string().max(160) }).partial();
export type WebcamMultiInputPayload = z.infer<typeof WebcamMultiInputPayloadSchema>;

export const PrepareRtcScreenCapturePayloadSchema = z.object({
  sessionId: z.string().min(1).max(160),
  screenDeviceId: z.string().max(160).optional(),
});
export type PrepareRtcScreenCapturePayload = z.infer<typeof PrepareRtcScreenCapturePayloadSchema>;

export const MEETING_STORES = ["chrome", "firefox", "edge"] as const;
export type MeetingStore = (typeof MEETING_STORES)[number];
export const MOBILE_PLATFORMS = ["ios", "android"] as const;
export type MobilePlatform = (typeof MOBILE_PLATFORMS)[number];

/** Validation schema for the FIRST invoke argument (absent = no validation / no argument). */
export const DESKTOP_INVOKE_PAYLOAD_SCHEMAS: Partial<Record<DesktopInvokeMethod, z.ZodTypeAny>> = {
  authSignIn: AuthSignInPayloadSchema,
  authStart: AuthStartPayloadSchema.optional(),
  acceptLegalTerms: AcceptLegalTermsPayloadSchema,
  saveConfig: DesktopConfigDraftSchema,
  checkForAppUpdate: UpdateRequestPayloadSchema.optional(),
  downloadAppUpdate: UpdateRequestPayloadSchema.optional(),
  installDownloadedAppUpdate: UpdateRequestPayloadSchema.optional(),
  refreshCloudState: RefreshCloudStatePayloadSchema.optional(),
  upsertCloudDevice: UpsertCloudDevicePayloadSchema,
  deleteCloudDevice: DeleteCloudDevicePayloadSchema,
  runShortcutApp: z.string().min(1).max(120),
  triggerRemoteKey: z.string().min(1).max(120),
  testRemoteBinding: TestRemoteBindingPayloadSchema,
  refreshHomeAssistantPairingCode: RefreshHaPairingPayloadSchema,
  requestCapturePermission: RequestCapturePermissionPayloadSchema,
  checkWindowsWebcamMultiInput: WebcamMultiInputPayloadSchema.optional(),
  prepareAlexaRtcScreenCapture: PrepareRtcScreenCapturePayloadSchema,
  openMeetingStore: z.enum(MEETING_STORES),
  openMobileAppStore: z.enum(MOBILE_PLATFORMS),
  openLegalCenter: z.string().max(80).optional(),
};

/* ------------------------------------------------------------------ */
/* Result shapes                                                        */
/* ------------------------------------------------------------------ */

export interface BootstrapSnapshot {
  config: DesktopConfig;
  license: LicenseState;
  runtime: RuntimeInfo;
  serviceConnection: ServiceConnectionState;
  appUpdate: AppUpdateState;
  alexa: AlexaRuntimeStatus;
  cloudSync: CloudSyncStatus;
}

export interface ConfigData {
  config: DesktopConfig;
}

export interface DeviceCodeIssued {
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresAt: string;
}

export interface WebcamMultiInputCheck {
  supported: boolean;
  inUseBy: string[];
  details: string;
}

/* ------------------------------------------------------------------ */
/* Typed contract: method -> (args, result)                             */
/* ------------------------------------------------------------------ */

export interface DesktopInvokeContract {
  authSignIn: { args: [credentials: AuthSignInPayload]; result: ActionResult<ConfigData> };
  /** Resolves when the flow completes/cancels. Device code is pushed as daemon event AUTH_DEVICE_CODE_ISSUED (meta = DeviceCodeIssued). */
  authStart: { args: [payload?: AuthStartPayload]; result: ActionResult<ConfigData> };
  authCancel: { args: [payload?: JsonObject]; result: ActionResult };
  authSignOut: { args: []; result: ActionResult<ConfigData> };
  acceptLegalTerms: { args: [payload: AcceptLegalTermsPayload]; result: ActionResult<ConfigData> };

  getBootstrapSnapshot: { args: []; result: BootstrapSnapshot };
  getConfig: { args: []; result: DesktopConfig };
  saveConfig: { args: [draft: z.input<typeof DesktopConfigDraftSchema>]; result: ActionResult<ConfigData> };
  resetConfigAndPairing: { args: []; result: ActionResult<ConfigData> };
  syncCurrentComputerMacs: { args: []; result: ActionResult<ConfigData & { macAddresses: string[] }> };

  getCloudSyncStatus: { args: []; result: CloudSyncStatus };
  refreshCloudState: { args: [payload?: RefreshCloudStatePayload]; result: ActionResult<ConfigData & { sync: CloudSyncStatus }> };
  upsertCloudDevice: { args: [payload: UpsertCloudDevicePayload]; result: ActionResult<ConfigData> };
  deleteCloudDevice: { args: [payload: DeleteCloudDevicePayload]; result: ActionResult<ConfigData> };

  runShortcutApp: { args: [shortcutId: string]; result: ActionResult<ExecutionResult> };
  triggerRemoteKey: { args: [keyId: string]; result: ActionResult<ExecutionResult> };
  testRemoteBinding: { args: [binding: TestRemoteBindingPayload]; result: ActionResult<ExecutionResult> };
  resetRemoteBindingsToDefault: { args: []; result: ActionResult<ConfigData> };
  pickAppTarget: { args: []; result: ActionResult<{ path: string | null }> };

  getAlexaStatus: { args: []; result: AlexaRuntimeStatus };
  getHomeKitStatus: { args: []; result: IntegrationStatus };
  getMatterStatus: { args: []; result: IntegrationStatus };
  getHomeAssistantBridgeStatus: { args: []; result: HomeAssistantBridgeStatus };
  refreshHomeAssistantPairingCode: { args: [payload?: RefreshHaPairingPayload]; result: ActionResult<HomeAssistantBridgeStatus> };
  resetHomeKitPairingData: { args: []; result: ActionResult<IntegrationStatus> };
  resetMatterPairingData: { args: []; result: ActionResult<IntegrationStatus> };
  getHomeKitScreenOptions: { args: []; result: CaptureDevice[] };

  getCapturePermissionsStatus: { args: []; result: CapturePermissionsStatus };
  requestCapturePermission: { args: [payload: RequestCapturePermissionPayload]; result: ActionResult<CapturePermissionsStatus> };
  getServiceCaptureDevices: { args: []; result: CaptureDevice[] };
  getLiveCaptureState: { args: []; result: LiveCaptureState };
  checkWindowsWebcamMultiInput: { args: [payload?: WebcamMultiInputPayload]; result: ActionResult<WebcamMultiInputCheck> };
  openWindowsCameraSettings: { args: []; result: ActionResult };
  prepareAlexaRtcScreenCapture: { args: [payload: PrepareRtcScreenCapturePayload]; result: ActionResult<{ sourceId: string }> };

  getRuntimeInfo: { args: []; result: RuntimeInfo };
  getDaemonEventHistory: { args: []; result: DaemonEvent[] };
  getAuditTrail: { args: []; result: AuditEntry[] };
  clearAuditTrail: { args: []; result: ActionResult };
  getMeetingPresence: { args: []; result: MeetingPresence };
  openMeetingStore: { args: [store: MeetingStore]; result: ActionResult };

  getAppUpdateState: { args: []; result: AppUpdateState };
  checkForAppUpdate: { args: [payload?: UpdateRequestPayload]; result: AppUpdateState };
  downloadAppUpdate: { args: [payload?: UpdateRequestPayload]; result: AppUpdateState };
  installDownloadedAppUpdate: { args: [payload?: UpdateRequestPayload]; result: ActionResult };

  openSubscriptionManagement: { args: []; result: ActionResult };
  openPricingPlans: { args: []; result: ActionResult };
  openMobileAppStore: { args: [platform: MobilePlatform]; result: ActionResult };
  openLegalCenter: { args: [sectionId?: string]; result: ActionResult };
}

/* Compile-time guard: contract keys == channel keys (both directions). */
type _ContractCoversChannels = DesktopInvokeMethod extends keyof DesktopInvokeContract ? true : never;
type _ChannelsCoverContract = keyof DesktopInvokeContract extends DesktopInvokeMethod ? true : never;
export const DESKTOP_CONTRACT_GUARD: [_ContractCoversChannels, _ChannelsCoverContract] = [true, true];

/* ------------------------------------------------------------------ */
/* Push events + send payloads                                          */
/* ------------------------------------------------------------------ */

export const AlexaRtcSessionCommandSchema = z.object({
  requestId: z.string(),
  sessionId: z.string(),
  cameraId: z.string(),
  kind: z.enum(["offer", "stop"]),
  offer: z.object({ format: z.literal("SDP"), value: z.string() }).nullable(),
});
export type AlexaRtcSessionCommand = z.infer<typeof AlexaRtcSessionCommandSchema>;

export const AlexaRtcSessionCommandResultSchema = z.object({
  requestId: z.string(),
  sessionId: z.string(),
  ok: z.boolean(),
  answer: z.object({ format: z.literal("SDP"), value: z.string() }).nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
});
export type AlexaRtcSessionCommandResult = z.infer<typeof AlexaRtcSessionCommandResultSchema>;

export const AlexaRtcDiagnosticEventSchema = z.object({
  /** ALEXA_CAMERA_RTC_* */
  type: z.string().min(1).max(120),
  sessionId: z.string().nullable(),
  meta: JsonObjectSchema,
});
export type AlexaRtcDiagnosticEvent = z.infer<typeof AlexaRtcDiagnosticEventSchema>;

export interface HomeKitTalkbackAudioMessage {
  sessionId: string;
  chunkBase64: string;
  sampleRate: number;
  ended: boolean;
}

export interface DesktopEventPayloads {
  daemonEvent: DaemonEvent;
  serviceConnectionStateChanged: ServiceConnectionState;
  appUpdateStateChanged: AppUpdateState;
  auditTrailChanged: AuditEntry[];
  liveCaptureStateChanged: LiveCaptureState;
  meetingPresenceChanged: MeetingPresence;
  homeKitTalkbackAudioMessage: HomeKitTalkbackAudioMessage;
  alexaRtcSessionCommand: AlexaRtcSessionCommand;
}

export interface DesktopSendPayloads {
  submitAlexaRtcSessionCommandResult: AlexaRtcSessionCommandResult;
  emitAlexaRtcDiagnosticEvent: AlexaRtcDiagnosticEvent;
}

/* ------------------------------------------------------------------ */
/* window.remoteRelayDesktop                                            */
/* ------------------------------------------------------------------ */

export type DesktopInvokeApi = {
  [K in DesktopInvokeMethod]: (...args: DesktopInvokeContract[K]["args"]) => Promise<DesktopInvokeContract[K]["result"]>;
};

export type DesktopEventSubscriptions = {
  [K in DesktopEventName as `on${Capitalize<K>}`]: (handler: (payload: DesktopEventPayloads[K]) => void) => () => void;
};

export type DesktopSendApi = {
  [K in DesktopSendName]: (payload: DesktopSendPayloads[K]) => void;
};

/** The exact object exposed by preload via contextBridge.exposeInMainWorld("remoteRelayDesktop", ...). */
export type RemoteRelayDesktopApi = DesktopInvokeApi & DesktopEventSubscriptions & DesktopSendApi;

export const DESKTOP_BRIDGE_GLOBAL = "remoteRelayDesktop" as const;
