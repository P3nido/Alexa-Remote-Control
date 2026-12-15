/**
 * Ports (dependency-injection interfaces). Core implements defaults; daemon/desktop/tests
 * inject alternatives. Types only - no runtime code here.
 */
import type { JsonObject } from "./json.js";
import type {
  AlexaCommandAck,
  AlexaRuntimeStatus,
  ExecutionResult,
  RtcAnswer,
  SensorEntry,
  SnapshotResult,
} from "./alexa-mqtt.js";
import type { DesktopConfig, ShortcutAppType } from "./desktop-config.js";
import type {
  CaptureDevice,
  DaemonEvent,
  HomeAssistantBridgeStatus,
  IntegrationName,
  IntegrationStatus,
  MeetingPresence,
} from "./domain.js";
import type { ServiceCommandRequest, ServiceCommandResult } from "./routing.js";
import type { AuthSessionSync, ServiceStateSnapshot } from "./service-ipc.js";
import type { LogLevel } from "./alexa-mqtt.js";

export interface Logger {
  debug(message: string, meta?: JsonObject): void;
  info(message: string, meta?: JsonObject): void;
  warn(message: string, meta?: JsonObject): void;
  error(message: string, meta?: JsonObject): void;
}

export type LogSink = (level: LogLevel, message: string, meta: JsonObject) => void;

export interface Clock {
  now(): Date;
}

export interface ProcessRunOptions {
  timeoutMs?: number;
  windowsHide?: boolean;
  /** used for custom sensors / terminal commands; never for power commands */
  shell?: boolean;
  /**
   * Written to the child's stdin, then stdin is closed. Use this for secrets so they never
   * appear on the process command line (visible to other local users through process listings).
   */
  stdin?: string;
}

/** Executes OS processes. Tests inject a recorder; power uses dry-run unless explicitly disabled. */
export interface ProcessRunner {
  run(file: string, args: readonly string[], options?: ProcessRunOptions): Promise<ExecutionResult>;
}

/** Concrete OS invocation for a power action (data, not side effects). */
export interface PowerCommandSpec {
  file: string;
  args: string[];
  description: string;
}

/**
 * Encrypts small secrets at rest. Implementations:
 *  - DPAPI (Windows, CurrentUser or LocalMachine scope, via PowerShell ProtectedData)
 *  - Electron safeStorage (desktop main only)
 *  - AES-256-GCM with a key file (portable fallback)
 *  - plaintext (tests only)
 */
export interface SecretProtector {
  readonly kind: "dpapi" | "safe_storage" | "file" | "plaintext_test";
  isAvailable(): Promise<boolean>;
  protect(plain: Uint8Array): Promise<Uint8Array>;
  unprotect(cipher: Uint8Array): Promise<Uint8Array>;
}

/** Typed encrypted JSON blob store (credentials bundle, auth tokens). */
export interface SecureStore<T> {
  load(): Promise<T | null>;
  save(value: T): Promise<void>;
  clear(): Promise<void>;
}

/** Desktop-session input: virtual remote keys + app/url/command launching. */
export interface InputAdapter {
  pressRemoteKey(keyId: string): Promise<ExecutionResult>;
  launchTarget(target: { type: ShortcutAppType; target: string }): Promise<ExecutionResult>;
}

export interface CameraAdapter {
  listDevices(): Promise<CaptureDevice[]>;
  snapshot(cameraId: string): Promise<SnapshotResult>;
  setCaptureEnabled(cameraId: string, enabled: boolean): Promise<void>;
}

/** Terminates an Alexa WebRTC session (implemented by the renderer process). */
export interface RtcSessionHandler {
  handleOffer(request: { sessionId: string; cameraId: string; sdp: string }): Promise<RtcAnswer>;
}

export interface MeetingPresenceProvider {
  get(): Promise<MeetingPresence>;
  onChange(listener: (presence: MeetingPresence) => void): () => void;
}

export interface SensorProvider {
  /** Reads every enabled sensor once. Unavailable sensors come back with available=false. */
  readAll(config: DesktopConfig): Promise<SensorEntry[]>;
}

/** HomeKit / Matter / Alexa / Home Assistant integration lifecycle. */
export interface IntegrationAdapter {
  readonly name: IntegrationName;
  start(): Promise<void>;
  stop(): Promise<void>;
  status(): Promise<IntegrationStatus>;
  resetPairing(): Promise<IntegrationStatus>;
}

/** In-process handler used instead of IPC when the user app embeds the service (or in tests). */
export type UserAppProxyHandler = (request: ServiceCommandRequest) => Promise<ServiceCommandResult>;

/** Public surface of the daemon's service host (apps/daemon createServiceHost). */
export interface ServiceHostApi {
  start(): Promise<void>;
  stop(): Promise<void>;
  getState(): ServiceStateSnapshot;
  getAlexaStatus(): AlexaRuntimeStatus;
  getHomeAssistantBridgeStatus(): HomeAssistantBridgeStatus;
  refreshHomeAssistantPairingCode(): Promise<HomeAssistantBridgeStatus>;
  /** Control plane: hand the cloud session to the service (null session = sign out). */
  syncAuth(sync: AuthSessionSync): Promise<void>;
  /** Control plane: replace the service's view of the desktop config. */
  applyConfig(config: DesktopConfig): Promise<void>;
  /** Provision (if needed) and (re)connect MQTT. Resolves with the resulting status. */
  ensureAlexaProvisioned(options?: { force?: boolean }): Promise<AlexaRuntimeStatus>;
  /** Route + execute an internal command (same path MQTT/HA/IPC commands take). */
  executeCommand(request: ServiceCommandRequest): Promise<ServiceCommandResult>;
  /** Attach/detach an in-process user-app proxy (embedded mode). IPC user apps attach automatically. */
  attachUserApp(handler: UserAppProxyHandler | null): void;
  onEvent(listener: (event: DaemonEvent) => void): () => void;
  onAck(listener: (ack: AlexaCommandAck) => void): () => void;
}
