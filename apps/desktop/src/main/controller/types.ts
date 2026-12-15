import type {
  AlexaRtcSessionCommandResult,
  AppUpdateState,
  AuditEntry,
  AuthTokens,
  CameraAdapter,
  CapturePermissionsStatus,
  Clock,
  DeviceStartResponse,
  DesktopConfig,
  DesktopEventName,
  DesktopEventPayloads,
  DesktopInvokeApi,
  DesktopSendName,
  InputAdapter,
  IntegrationAdapter,
  Logger,
  MeetingPresenceProvider,
  RuntimeInfo,
  SecureStore,
  ServiceConnectionState,
  TokenResponse,
  WebcamMultiInputCheck,
} from "@remoterelay/shared";
import type { CloudApiClient } from "@remoterelay/core";
import type { LiveCaptureStore } from "./live-capture.js";
import type { ServiceConnection } from "../service-connection.js";

/** Structural subset of DesktopConfigRepository. */
export interface ConfigStore {
  load(): Promise<DesktopConfig>;
  save(config: DesktopConfig): Promise<DesktopConfig>;
  update(mutator: (current: DesktopConfig) => DesktopConfig | Promise<DesktopConfig>): Promise<DesktopConfig>;
  onChange(listener: (config: DesktopConfig) => void): () => void;
}

/** Structural subset of BoundedLog<AuditEntry>. */
export interface AuditSink {
  append(entry: AuditEntry): Promise<void>;
  list(): AuditEntry[];
  clear(): Promise<void>;
  onChange(listener: (entries: AuditEntry[]) => void): () => void;
}

export interface CapturePermissionsPort {
  get(): Promise<CapturePermissionsStatus>;
  request(kind: "camera" | "microphone" | "screen"): Promise<CapturePermissionsStatus>;
}

export interface ScreenSourcePort {
  /** Returns a desktopCapturer-style source id, or null when no screen is available. */
  pickSourceId(preferred?: string): Promise<string | null>;
}

export type WaitForDeviceLogin = (
  api: CloudApiClient,
  start: DeviceStartResponse,
  options: { signal: AbortSignal; sleep?: (ms: number) => Promise<void> },
) => Promise<TokenResponse>;

export interface DesktopControllerDeps {
  configStore: ConfigStore;
  tokenStore: SecureStore<AuthTokens>;
  createCloudClient: (options: { baseUrl: string; getAccessToken: () => string | null }) => CloudApiClient;
  service: ServiceConnection;
  input: InputAdapter;
  camera: CameraAdapter;
  meeting: MeetingPresenceProvider;
  homekit: IntegrationAdapter;
  matter: IntegrationAdapter;
  liveCapture: LiveCaptureStore;
  rtc: { handleResult(result: AlexaRtcSessionCommandResult): boolean };
  audit: AuditSink;
  permissions: CapturePermissionsPort;
  screenSources: ScreenSourcePort;
  /** Must itself refuse anything that is not http(s). */
  openExternal: (url: string) => Promise<void>;
  openCameraSettings: () => Promise<void>;
  pickFile: () => Promise<string | null>;
  listMacAddresses: () => string[];
  getRuntimeInfo: (connection: ServiceConnectionState) => RuntimeInfo;
  apiBaseUrl: string;
  platform: string;
  hostname: string;
  appVersion: string;
  /** REMOTERELAY_FAKE_UPDATE=1 turns on the simulated updater. */
  fakeUpdate?: boolean;
  installUpdate?: () => void;
  checkWebcamMultiInput?: (deviceId?: string) => Promise<WebcamMultiInputCheck>;
  clientName?: string;
  clock?: Clock;
  logger?: Logger;
  sleep?: (ms: number) => Promise<void>;
  waitForDeviceLogin?: WaitForDeviceLogin;
}

export interface DesktopController extends DesktopInvokeApi {
  readonly events: {
    on<K extends DesktopEventName>(name: K, listener: (payload: DesktopEventPayloads[K]) => void): () => void;
  };
  /** Handlers for DESKTOP_SEND_CHANNELS; payloads are validated inside. */
  readonly send: Readonly<Record<DesktopSendName, (payload: unknown) => void>>;
  /** Loads the persisted session, starts the service connection and hands it the session. */
  start(): Promise<void>;
  stop(): Promise<void>;
  getAppUpdateStateSnapshot(): AppUpdateState;
}
