# REA Remote Control: architecture and contracts

A reverse-engineering study of a PC voice-control daemon (voice control of a Windows PC through Alexa),
written as a TypeScript monorepo. The code talks only to a **local mock cloud** and contains no
production endpoints, client ids or domains.

Root: the repository root (referred to as `<ROOT>` below).

---

## 1. Topology

```
 Alexa skill (simulated)                         LAN
 ┌──────────────────────┐                         ▲  WoL magic packet (UDP 9)
 │ apps/mock-cloud      │                         │  (power-on comes from ANOTHER device)
 │  HTTP /v1  :8790     │◄──── REST (Bearer) ─────┤
 │  aedes MQTT :1884    │◄──── MQTT (outbound) ───┤
 │  dev CLI send-command│                         │
 └──────────────────────┘                         │
            ▲ command topic  ▼ ack / telemetry    │
 ┌──────────┴─────────────────────────────────────┴──────────────┐
 │ apps/daemon  (SYSTEM service role, headless, `node`/tsx)      │
 │  ServiceHost = core: MqttRuntime + alexa decode/map + policy  │
 │  + PowerController + TelemetryPublisher + ServiceIpcServer    │
 │  + HomeAssistantBridgeServer (127.0.0.1:8793 /ha/v1/*)         │
 └───────────────▲───────────────────────────────────────────────┘
                 │ named pipe \\.\pipe\remoterelay.service.v1 (line JSON, ipcVersion 1)
                 │ proxy.request for USER-SESSION commands (keys, app launch, camera, sources)
 ┌───────────────┴───────────────────────────────────────────────┐
 │ apps/desktop (Electron, user session)                          │
 │  main: ServiceIpcClient (role user_app) | embedded ServiceHost │
 │        CloudApiClient, config repo, auth, input/camera adapters│
 │  preload: window.remoteRelayDesktop (48 invoke methods)        │
 │  renderer: React, 5 tabs, i18n, app lock, plan gating, WebRTC   │
 └────────────────────────────────────────────────────────────────┘
```

Design rule: the **SYSTEM service** owns MQTT, power and telemetry (survives
logoff). Anything that needs the interactive desktop (keys, screen, camera, app launch, source
selection) is **proxied to the user app** over local IPC. Power-on is impossible from the daemon
(`POWER_ON_REQUIRES_EXTERNAL_SENDER`). It needs WoL from another device.

## 2. Packages and dependencies

| Package | Path | Depends on | Runtime |
|---|---|---|---|
| `@remoterelay/shared` | packages/shared | zod | isomorphic (Node + browser) |
| `@remoterelay/core` | packages/core | shared, mqtt, node-forge, zod | Node; `./policy` and `./alexa` subpaths are isomorphic |
| `@remoterelay/mock-cloud` | apps/mock-cloud | shared, aedes, mqtt, node-forge, zod | Node (tsx) |
| `@remoterelay/daemon` | apps/daemon | shared, core | Node (tsx) |
| `@remoterelay/desktop` | apps/desktop | shared, core, daemon, electron, react, radix | Electron |

Dependency direction is strict: `shared ← core ← daemon ← desktop`, and `shared ← mock-cloud`.
mock-cloud must NOT import core (it is an independent "server"). Tests may import anything.

All `package.json`, `tsconfig*.json`, root `vitest.config.ts` and the barrels
`packages/shared/src/**`, `packages/core/src/index.ts`, `packages/core/src/util/index.ts` are
**architect-owned**: feature tasks must not edit them. If a dependency is missing, report it
in your final message instead of editing package.json.

## 3. Conventions

- **ESM everywhere** (`"type": "module"`). TypeScript `module/moduleResolution: NodeNext`, so
  relative imports use the `.js` extension (`import { x } from "./foo.js"`). The renderer uses
  `moduleResolution: Bundler` (`tsconfig.renderer.json`).
- Workspace packages export **TypeScript sources** (`exports` points to `src/*.ts`). There is no
  per-package build. Node processes run through `tsx`; Electron main/preload are bundled with
  esbuild to CJS (`dist/main/main.cjs`, `dist/preload/preload.cjs`); the renderer is built with Vite.
- **Strict TS**: `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax` (use `import type`).
  **No `any`** (use `unknown` plus narrowing or zod). No `@ts-ignore`/`@ts-nocheck`. Non-null `!` only with a comment.
- Validate every boundary input (MQTT payload, HTTP body, IPC message, renderer args) with the
  shared zod schemas or the core sanitizers. Never trust `JSON.parse` output.
- Never throw across a process boundary: return `ActionResult` (`ok()/fail()`) or a
  `ServiceCommandResult` with `ok:false`.
- Side effects go behind ports (`ProcessRunner`, `SecretProtector`, `InputAdapter`, `CameraAdapter`,
  `MqttConnectFn`, `fetchImpl`, `Clock`). Constructors take an options object.
- **Power is dry-run by default** (`REMOTERELAY_POWER_DRY_RUN` must be exactly `0` or `false` to
  run real commands). Tests must never execute shutdown/hibernate/suspend.
- Only `process.env` reads go through helpers that take an `EnvBag`. Env var names live in `ENV_VARS`.
- Tests: vitest. File naming `*.test.ts` next to the code (`src/**`) or in `test/`. Use ephemeral
  ports (`0`), temp dirs (`fs.mkdtemp(os.tmpdir())`) and unique pipe names
  (`\\.\pipe\remoterelay-test-<uuid>` on Windows, `<tmp>/rr-<uuid>.sock` elsewhere). Clean up in `afterEach`.
- Run tests from `<ROOT>`: `npx vitest run <path>`. Typecheck: `npx tsc -p <pkg>/tsconfig.json`.
- Logging: `createLogger({ scope })` from core/util; never log tokens, private keys, passwords or pairing codes.
- Formatting: 2-space indent, double quotes, semicolons, trailing commas.

## 4. Shared contracts (packages/shared/src)

| File | Main exports |
|---|---|
| json.ts | `JsonValue`, `JsonObject`, `JsonValueSchema`, `JsonObjectSchema`, `IsoDateSchema` |
| sanitize.ts | `isRecord`, `sanitizeMetaValue`, `sanitizeMetaObject`, `MetaLimits`, `sanitizeText`, `sanitizeNullableText`, `normalizeIsoDate`, `normalizePositiveInteger`, `clampInteger`, `normalizeMacAddress`, `normalizeMacAddressList`, `toBoolean` |
| result.ts | `ActionResult<T>`, `ok`, `okEmpty`, `fail`, `actionResultSchema`, `COMMON_ERROR_CODES` |
| constants.ts | `COMMAND_LIMITS`, `MQTT_RUNTIME_LIMITS`, `CONFIG_LIMITS`, `SOURCE_LIMITS`, `APP_LOCK`, `PRO_TRIAL_DURATION_SECONDS`, `DEFAULTS`, `ENV_VARS`, `EnvBag`, `SECRET_BACKENDS` |
| alexa-mqtt.ts | `ALEXA_ACTIONS`, `AlexaCommandWireSchema`, `AlexaCommandSchema`/`AlexaCommand`, `AlexaDecodeResult`, `ALEXA_DECODE_ERROR_CODES`, `AlexaCommandAckSchema`/`AlexaCommandAck`, `ACK_STATUSES`, `ACK_ERROR_CODES`, `ExecutionResult`, `SnapshotResult`, `RtcSessionResult`, `PowerStateInfo`, telemetry schemas (`DaemonTelemetryEvent`, `SensorSnapshotTelemetry`, `PowerStateTelemetry`, `TelemetryMessage`, `SensorEntry`, `TELEMETRY_EVENT_TYPES`), `AlexaDeviceCredentialsSchema`, `MqttTopics`, `AlexaCommandMapping`, `AlexaMappingOptions`, `AlexaRuntimeStatus`, `MqttConnectionState`, `DEFAULT_ALEXA_CAMERA_ID`, `SCREEN_CAMERA_IDS` |
| desktop-config.ts | `DesktopConfigSchema`/`DesktopConfig` and every sub-schema, enum tuples (`SUBSCRIPTION_PLANS`, `REMOTE_KEY_DEFINITIONS`, `REMOTE_ACTION_TYPES`, `SHORTCUT_APP_TYPES`, `POWER_ACTIONS`, `PREDEFINED_SENSOR_DEFINITIONS`, ...), `AuthTokensSchema`, `RENDERER_EDITABLE_CONFIG_KEYS`, `DesktopConfigDraftSchema` |
| licensing.ts | `PLAN_FEATURES`, `PlanFeature`, `PLAN_FEATURE_MATRIX`, `PLAN_LIMITS`, `LicenseState`, `LICENSE_BLOCK_REASONS`, `SubscriptionFields(Schema)` |
| routing.ts | `SERVICE_ROUTES`, `SERVICE_OWNED_COMMANDS`, `USER_APP_PROXY_COMMANDS`, `USER_APP_PROXY_PREFIXES`, `CONTROL_PLANE_COMMANDS`, `UNSUPPORTED_POWER_ON_COMMANDS`, `UNSUPPORTED_COMMAND_PREFIXES`, `RoutingDecision`, `ServiceCommandRequest(Schema)`, `ServiceCommandResult(Schema)`, `COMMAND_ORIGINS`, arg schemas, `SERVICE_COMMAND_ARG_SCHEMAS` |
| domain.ts | `DaemonEvent`, `AuditEntry`, `MeetingPresence`, `IntegrationStatus`, `HomeAssistantBridgeStatus`, `CaptureDevice`, `CapturePermissionsStatus`, `LiveCaptureState`, `AppUpdateState`, `ServiceConnectionState`, `RuntimeInfo`, `CloudSyncStatus`, `LOCAL_EVENT_TYPES` |
| service-ipc.ts | `IpcMessageSchema`/`IpcMessage`/`IpcMessageOf<T>`, `IPC_ERROR_CODES`, `IPC_AGENT_ROLES`, `AuthSessionSync(Schema)`, `ServiceStateSnapshot(Schema)`, `UserAppState(Schema)`; control-plane contracts used by both daemon and desktop main (T14): `ConfigSyncArgs/Result`, `IntegrationReconcileArgs/Result`, `CredentialsSyncResult`, `HaPairingRefreshResult`, `ServiceStateGetResultSchema`, `EmptyArgsSchema` |
| cloud-api.ts | `CLOUD_ROUTES`, `buildCloudPath`, request/response schemas for every `/v1` route (see §7) |
| desktop-ipc.ts | `DESKTOP_INVOKE_CHANNELS` (48), `DESKTOP_EVENT_CHANNELS` (8), `DESKTOP_SEND_CHANNELS` (2), `DesktopInvokeContract`, `RemoteRelayDesktopApi`, `DESKTOP_INVOKE_PAYLOAD_SCHEMAS`, `BootstrapSnapshot`, RTC session payloads, `DESKTOP_BRIDGE_GLOBAL` |
| ha-bridge.ts | `HA_BRIDGE_ROUTES`, `HA_PAIRING_CODE_TTL_SECONDS`, HA request/response schemas, `HA_ALLOWED_COMMANDS` |
| ports.ts | `ProcessRunOptions` (`timeoutMs`, `windowsHide`, `shell`, `stdin`: written to the child then closed, used to keep secrets off the command line), `Logger`, `LogSink`, `Clock`, `ProcessRunner`, `PowerCommandSpec`, `SecretProtector`, `SecureStore<T>`, `InputAdapter`, `CameraAdapter`, `RtcSessionHandler`, `MeetingPresenceProvider`, `SensorProvider`, `IntegrationAdapter`, `UserAppProxyHandler`, `ServiceHostApi` |
| i18n.ts | `SUPPORTED_LOCALES`, `I18N_EN`, `I18nKey`, `I18N_KEYS`, `formatMessage` |

## 5. Core module API (packages/core/src/<module>/index.ts)

Each module's `index.ts` exports **exactly** these names (plus types they reference). Internal
helpers stay unexported, so the barrel never has name collisions. `util` is already written.

### 5.1 `alexa/` (isomorphic, no `node:` imports)
```ts
decodeAlexaCommand(raw: unknown): AlexaDecodeResult           // raw: Uint8Array | string | object
// generic payloads use sanitizeMetaObject from @remoterelay/shared (COMMAND_LIMITS: depth 4, 32 keys, 32 items, 1024 chars)
interface BuildAckInput {
  command?: { commandId: string | null; action: string | null; correlationToken: string | null; requestId: string | null } | null;
  credentials?: { deviceId: string; thingName: string } | null;
  topic?: string | null; receivedAt?: string | Date | null; completedAt?: string | Date | null;
  status: string;                     // normalized to ACK_STATUSES, unknown -> "FAILED"
  execution?: ExecutionResult | null; snapshot?: SnapshotResult | null;
  rtcSession?: RtcSessionResult | null; powerState?: PowerStateInfo | null;
  errorCode?: string | null; errorMessage?: string | null;
}
buildAlexaCommandAck(input: BuildAckInput): AlexaCommandAck   // always passes AlexaCommandAckSchema
buildAckFromServiceResult(input: { command: AlexaCommand; result: ServiceCommandResult;
  credentials: { deviceId: string; thingName: string } | null; topic: string | null;
  receivedAt: string; completedAt?: string }): AlexaCommandAck
mapAlexaCommandToServiceCommand(command: AlexaCommand, options?: AlexaMappingOptions): AlexaCommandMapping
resolveCameraNamespace(cameraId: string): "media.camera" | "media.screen"
```
Decoder rules: Uint8Array is decoded as UTF-8 via TextDecoder. Empty gives `EMPTY_PAYLOAD`, bad JSON gives `INVALID_JSON`,
a non-object gives `INVALID_PAYLOAD`. commandId is trimmed and capped at 160 chars, empty gives `INVALID_COMMAND_ID`. action is
lower-cased; anything outside the whitelist gives `UNSUPPORTED_ACTION`. `remote.key` needs keyId, `shortcut.run` needs shortcutId,
`source.select` needs a positive int sourceId (a number or numeric string). sentAt is normalized ISO or null. correlationToken/requestId are capped at 256 chars,
requestedBy at 120. payload: rtc offer → `{cameraId (lower, default computer_webcam), sessionId ≤160, offer{format:"SDP", value ≤64KiB, NULs stripped}}`;
capture.set → `{cameraId (lower, required), enabled (bool | number | "true/on/1/false/off/0")}`; otherwise
`sanitizeMetaObject` (shared). On failure `commandId` is echoed when it could be read.
Ack: `kind:"command_ack"`, `schemaVersion:1`. stdout/stderr are capped at 512, errorCode at 80, errorMessage at 256, snapshot base64 at 96 KiB
with whitespace stripped. **Decode failures → status `INVALID`**. Unsupported mapping → `UNSUPPORTED`.
Mapping (default mapping of the service-owned runtime):

| Alexa action | default | `extendedRouting: true` |
|---|---|---|
| power.turn_on | unsupported `POWER_ON_REQUIRES_EXTERNAL_SENDER` | same |
| power.turn_off | `power.off` `{force:false, serviceOwnedAuthorized:true}` | same |
| remote.key | unsupported `NOT_IMPLEMENTED` | `remote.key.execute {keyId, sourceId?}` |
| shortcut.run | unsupported `NOT_IMPLEMENTED` | `ui.app.launch {shortcutId}` |
| source.select | `source.selection.set {sourceId}` | same |
| camera.snapshot | `<ns>.snapshot {cameraId}` (cameraId from payload or `computer_webcam`) | same |
| camera.capture.set | `<ns>.capture.set {cameraId, enabled}` | same |
| camera.rtc_session.offer | `<ns>.rtc_session.offer {cameraId, sessionId, offer}` | same |

`<ns>` = `media.screen` when cameraId ∈ `SCREEN_CAMERA_IDS`, else `media.camera`.

### 5.2 `policy/` (isomorphic)
```ts
classifyServiceCommand(commandName: string, platform?: string): RoutingDecision
requiredFeatureForCommand(commandName: string, origin: CommandOrigin): PlanFeature | null
resolveLicenseState(input: SubscriptionFields & { isAuthenticated: boolean; deviceDisabledReason?: string | null }, nowMs?: number): LicenseState
isFeatureAllowed(license: LicenseState, feature: PlanFeature): boolean
subscriptionFieldsFromCloud(license: CloudLicense, nowMs?: number): SubscriptionFields
resolveMaxCustomSources(fields: Pick<SubscriptionFields, "subscriptionActive" | "subscriptionPlan" | "subscriptionEffectivePlan" | "subscriptionExpiresAt">, nowMs?: number): number
selectActiveShortcuts(config: DesktopConfig, nowMs?: number): ShortcutApp[]
findActiveShortcut(config: DesktopConfig, shortcutId: string, nowMs?: number): ShortcutApp | null
buildSourcesPreview(shortcuts: readonly ShortcutApp[], maxCustomSources: number): SourcePreview[]
resolveDeviceActivation(devices: readonly CloudDevice[]): CloudDevice[]
createDefaultRemoteBindings(): RemoteBinding[]
createDefaultShortcutsApps(): ShortcutApp[]
createDefaultDesktopConfig(options?: { now?: Date; cloudDeviceId?: string; random?: () => number }): DesktopConfig
normalizeDesktopConfig(input: unknown, options?: { now?: Date }): DesktopConfig      // never throws; result passes DesktopConfigSchema
applyRendererDraft(persisted: DesktopConfig, draft: unknown, nowMs?: number): DesktopConfig
resolvePowerActionForConfig(config: DesktopConfig): PowerAction
resolveRemoteBindingAction(config: DesktopConfig, keyId: string, sourceId?: number): { actionType: RemoteActionType; payload: string; systemPowerAction?: PowerAction } | null
validateAppLockPassword(password: string, confirmation: string): "TOO_SHORT" | "MISMATCH" | null
hashAppLockPassword(password: string, saltBase64?: string): Promise<{ salt: string; hash: string }>   // WebCrypto PBKDF2, APP_LOCK params
verifyAppLockPassword(password: string, saltBase64: string, hashBase64: string): Promise<boolean>     // constant-time compare
```
Rules: routing is exactly the tables in `routing.ts`, checked in this order: power-on/wol → control-plane → service-owned →
user-app (list or prefix; reason `USER_SESSION_OR_TCC_REQUIRED` on darwin) → unknown. Licensing: paidActive = plan ∈ {pro, ultimate} AND status ∈ {active,
trialing} AND (expiresAt null OR in the future). Effective plan = trial.active && endsAt in the future ? "pro" : plan.
maxCustomSources = 40 only for paid-active ultimate, else 20. `applyRendererDraft` only takes `RENDERER_EDITABLE_CONFIG_KEYS`
and caps shortcutsApps at `max(resolveMaxCustomSources(persisted), persisted.shortcutsApps.length)` (never below
what is already stored), then re-normalizes and rebuilds `homeKitSourcesPreview`. Feature mapping for
`requiredFeatureForCommand`: power.off/shutdown/hibernate/suspend/session.execute → `remote_shutdown`;
media.camera.*/media.screen.*/mcp.* → `camera_streaming`; control-plane, telemetry.*, integration.*,
media.capture.devices.list, meeting.presence.get, source.catalog.get, source.selection.get → null; otherwise
origin `alexa_mqtt` → `alexa_remote_control`, origin home_assistant/homekit/matter → `paid_integrations`,
origin desktop_ui/service_ipc/test → null. Device activation: devices sorted by activationRank (null last,
then createdAt); the first `maxActiveDevices` are active, the rest `isActive:false, disabledReason:"DEVICE_DISABLED_BY_PLAN"`.

### 5.3 `provisioning/` (Node)
```ts
computeHostFingerprint(input: { hostname: string; platform: string; cloudDeviceId: string; macAddresses: readonly string[] }): string
  // sha256 hex of JSON.stringify({h: hostname.toLowerCase(), p: platform, d: cloudDeviceId, m: sorted normalized MACs})
listLocalMacAddresses(interfaces?: NodeJS.Dict<os.NetworkInterfaceInfo[]>): string[]   // non-internal, normalized, deduped
pickPrimaryMac(macs: readonly string[]): string | null
generateKeyAndCsr(input: { hostname: string; platform: string }): { privateKeyPem: string; csrPem: string }
  // RSA-2048 (node:crypto generateKeyPairSync), CSR via node-forge: CN "RemoteRelay <hostname>", O "RemoteRelay", OU <platform>, SHA-256
class CloudApiError extends Error { readonly httpStatus: number | null; readonly errorCode: string; readonly body: unknown }
interface CloudApiClientOptions { baseUrl: string; getAccessToken?: () => string | null | Promise<string | null>; fetchImpl?: typeof fetch; timeoutMs?: number }
class CloudApiClient {
  constructor(options: CloudApiClientOptions)
  loginWithPassword(body: PasswordLoginRequest): Promise<TokenResponse>
  refresh(refreshToken: string): Promise<TokenResponse>
  startDeviceLogin(clientName: string): Promise<DeviceStartResponse>
  pollDeviceToken(deviceCode: string): Promise<{ status: "ok"; tokens: TokenResponse } | { status: "pending"; reason: DeviceTokenPendingError }>
  approveDeviceCode(userCode: string): Promise<void>                       // mock-only route
  getProfile(): Promise<Profile>; acceptLegal(version: string): Promise<Profile>
  getLicense(): Promise<CloudLicense>; startProTrial(): Promise<CloudLicense>; getBilling(): Promise<CloudBilling>
  listDevices(): Promise<CloudDevice[]>; upsertDevice(body: DeviceUpsertRequest): Promise<CloudDevice>; deleteDevice(id: string): Promise<void>
  getAccountLinking(): Promise<AccountLinking>
  getDeviceAlexaIntegration(deviceId: string): Promise<DeviceAlexaIntegration>
  createProvisionIntent(deviceId: string, body: ProvisionIntentRequest): Promise<ProvisionIntentResponse>
  finalizeProvisionIntent(deviceId: string, intentId: string, body: ProvisionFinalizeRequest): Promise<ProvisionFinalizeResponse>
  devPublishCommand(deviceId: string, body: DevPublishCommandRequest): Promise<DevPublishCommandResponse>
  devListAcks(deviceId: string, commandId?: string): Promise<AlexaCommandAck[]>
  devSetPlan(email: string, body: DevSetPlanRequest): Promise<CloudLicense>
}
waitForDeviceLogin(api: CloudApiClient, start: DeviceStartResponse, options?: { signal?: AbortSignal; sleep?: (ms: number) => Promise<void> }): Promise<TokenResponse>
tokensFromResponse(response: TokenResponse, now?: Date): AuthTokens
isTokenExpiring(tokens: AuthTokens, nowMs?: number, skewMs?: number): boolean
credentialsFromFinalizeResponse(response: ProvisionFinalizeResponse, privateKeyPem: string): AlexaDeviceCredentials
provisionAlexaDevice(input: { api: CloudApiClient; deviceId: string; hostname: string; platform: string; macAddresses: readonly string[] }): Promise<AlexaDeviceCredentials>
  // requires ≥1 MAC (else CloudApiError errorCode "NO_LOCAL_MAC"); intent → CSR → finalize; private key never sent
```
All responses are zod-validated (a schema failure throws CloudApiError `INVALID_RESPONSE`). Error message =
`body.message || body.error || "HTTP <status>"`, errorCode = `body.error || "HTTP_<status>"`; network failures map to
`NETWORK_ERROR`, timeouts (AbortSignal.timeout) to `TIMEOUT`.

### 5.4 `mqtt/` (Node)
```ts
interface MqttRuntimeConfig { keepaliveSeconds: number; reconnectPeriodMs: number; publishTimeoutMs: number; readyTimeoutMs: number }
resolveMqttRuntimeConfig(env?: EnvBag): MqttRuntimeConfig       // clamps per MQTT_RUNTIME_LIMITS; readyTimeoutMs fixed 15000
type MqttConnectFn = (url: string, options: IClientOptions) => MqttClient     // from "mqtt"
buildMqttClientOptions(credentials: AlexaDeviceCredentials, config: MqttRuntimeConfig): { url: string; options: IClientOptions }
  // clientId, clean:true, keepalive, reconnectPeriod, queueQoSZero:true; mqtts:// → key/cert/ca + rejectUnauthorized:true;
  // username/password when present (mock broker)
  // throws INSECURE_MQTT_ENDPOINT for plaintext mqtt:// or ws:// to a non-loopback host (T14)
interface MqttRuntimeEvents {
  state: { state: MqttConnectionState; error: string | null };
  message: { topic: string; payload: Uint8Array; receivedAt: string };
}
class MqttRuntime {
  constructor(options: { credentials: AlexaDeviceCredentials; config?: MqttRuntimeConfig; connect?: MqttConnectFn; logger?: Logger; clock?: Clock })
  start(): Promise<void>        // resolves after CONNACK + SUBACK on topics.command (QoS 1); rejects after readyTimeoutMs
  stop(): Promise<void>
  publishJson(topic: string, payload: unknown): Promise<void>  // QoS 1; rejects if not connected or after publishTimeoutMs
  readonly state: MqttConnectionState
  readonly lastConnectedAt: string | null
  readonly lastError: string | null
  on<K extends keyof MqttRuntimeEvents>(event: K, listener: (payload: MqttRuntimeEvents[K]) => void): () => void
}
```

### 5.5 `telemetry/` (isomorphic)
```ts
buildDaemonTelemetryEvent(input: { credentials: { deviceId: string; thingName: string } | null; event: DaemonEvent }): DaemonTelemetryEvent
buildSensorSnapshotTelemetry(input: { credentials: {...} | null; sensors: readonly SensorEntry[]; emittedAt?: string }): SensorSnapshotTelemetry
buildPowerStateTelemetry(input: { credentials: {...} | null; powerState: PowerStateInfo; emittedAt?: string }): PowerStateTelemetry
computeSensorFingerprint(entry: SensorEntry): string     // stable JSON of everything except lastUpdatedAt
class TelemetryPublisher {
  constructor(options: { publish: (message: TelemetryMessage) => Promise<void>; credentials: () => { deviceId: string; thingName: string } | null; clock?: Clock; logger?: Logger })
  publishEvent(event: DaemonEvent): Promise<boolean>
  publishSensors(entries: readonly SensorEntry[]): Promise<number>   // only changed fingerprints; returns count sent (0 = skipped)
  publishPowerState(info: PowerStateInfo): Promise<boolean>          // deduped on state+reason
  resetDedup(): void
}
```
Meta in telemetry events is sanitized with the same limits as commands (`sanitizeMetaObject` from `@remoterelay/shared`).
Message text is capped at 512 chars and type at 120.

### 5.6 `power/` (Node)
```ts
createPowerCommand(action: PowerAction, platform: string, options?: { force?: boolean }): PowerCommandSpec
  // win32: shutdown.exe /s /t 0 [/f] | shutdown.exe /h | powershell.exe -NoProfile -NonInteractive -Command <SetSuspendState via System.Windows.Forms>
  // linux: systemctl poweroff|hibernate|suspend ; darwin: shutdown -h now | pmset sleepnow (hibernate+suspend)
  // other platforms: throws Error("UNSUPPORTED_PLATFORM")
resolvePowerDryRun(env?: EnvBag): boolean                  // true unless REMOTERELAY_POWER_DRY_RUN is "0" or "false"
class PowerController {
  constructor(options: { runner: ProcessRunner; platform: string; dryRun: boolean; logger?: Logger })
  readonly dryRun: boolean
  execute(action: PowerAction, options?: { force?: boolean }): Promise<ExecutionResult>   // dry-run: {status:"dry_run", exitCode:null, stdout:spec.description, stderr:""}
}
buildMagicPacket(mac: string): Uint8Array                   // 6×0xFF + 16×MAC = 102 bytes; throws on invalid MAC
sendWakeOnLan(mac: string, options?: { address?: string; port?: number; createSocket?: typeof dgram.createSocket }): Promise<void>  // broadcast, 255.255.255.255:9
class NodeProcessRunner implements ProcessRunner            // child_process.execFile; shell only if options.shell; default timeout 30s
createRecordingProcessRunner(result?: Partial<ExecutionResult>): ProcessRunner & { calls: Array<{ file: string; args: string[]; options?: ProcessRunOptions }> }
```

### 5.7 `sensors/` (Node)
```ts
parseCustomSensorOutput(type: CustomSensorType, stdout: string): number | boolean | null
class SystemSensorProvider implements SensorProvider {
  constructor(options: { runner: ProcessRunner; meeting?: MeetingPresenceProvider; clock?: Clock;
    system?: { cpus?: () => os.CpuInfo[]; totalmem?: () => number; freemem?: () => number; statfs?: (path: string) => Promise<{ bavail: number; blocks: number }> } })
}
```
CPU % from two `os.cpus()` samples (a delta since the previous call; the first call samples 100 ms apart), RAM % = used/total,
disk free % of the system drive (`fs.statfs`), GPU → `available:false`. Camera sensors report `value = captureEnabled`.
Custom sensors run `command` with `shell:true` (timeout 10 s); doorbell maps to sensorType "doorbell". Only enabled sensors are read.
Option `runCustomCommands` (default true): when false, custom sensors are reported `available:false` and nothing is executed.
The daemon passes `false` whenever it runs its own IPC server (standalone/SYSTEM service), because that config arrives from a
less-privileged user app (T14).

### 5.8 `config/` (Node)
```ts
resolveDataDir(options: { env?: EnvBag; platform: string; role: "service" | "user"; homeDir?: string }): string
  // env REMOTERELAY_DATA_DIR wins; win32 service: %ProgramData%\RemoteRelay\service, user: %APPDATA%\RemoteRelay;
  // linux: /var/lib/remoterelay | ~/.config/remoterelay ; darwin: /Library/Application Support/RemoteRelay | ~/Library/Application Support/RemoteRelay
class JsonFileStore<T> {
  constructor(options: { filePath: string; parse: (raw: unknown) => T; fallback: () => T })
  load(): Promise<T>            // missing/corrupt → fallback() (a corrupt file is renamed to *.corrupt-<ts>)
  save(value: T): Promise<void> // atomic: write tmp + rename, mkdir -p
}
class DesktopConfigRepository {
  constructor(options: { filePath: string; normalize: (raw: unknown) => DesktopConfig; createDefault: () => DesktopConfig })
  load(): Promise<DesktopConfig>
  save(config: DesktopConfig): Promise<DesktopConfig>                         // normalizes, stamps updatedAt
  update(mutator: (current: DesktopConfig) => DesktopConfig | Promise<DesktopConfig>): Promise<DesktopConfig>   // serialized
  onChange(listener: (config: DesktopConfig) => void): () => void
}
class BoundedLog<T> {
  constructor(options: { max: number; filePath?: string; parse?: (raw: unknown) => T[] })
  load(): Promise<void>; append(entry: T): Promise<void>; list(): T[]; clear(): Promise<void>; onChange(listener: (entries: T[]) => void): () => void
}
```
(normalize/createDefault are injected so config/ does not depend on policy/ within the same wave; callers
pass `normalizeDesktopConfig`/`createDefaultDesktopConfig`.)

### 5.9 `secrets/` (Node)
```ts
class FileKeySecretProtector implements SecretProtector       // AES-256-GCM; 32-byte key file created on first use (mode 0o600); format: iv(12)|tag(16)|ciphertext
class DpapiSecretProtector implements SecretProtector         // win32 only; PowerShell ProtectedData.Protect/Unprotect via ProcessRunner; the payload goes base64 over STDIN (never on the command line), base64 out on stdout; scope CurrentUser|LocalMachine
class PlaintextTestProtector implements SecretProtector       // tests only
class EncryptedJsonStore<T> implements SecureStore<T> {
  constructor(options: { filePath: string; protector: SecretProtector; parse: (raw: unknown) => T })
}   // file: {"v":1,"kind":<protector.kind>,"data":"<base64>"}; atomic writes; load() returns null when missing
createSecretProtector(options: { backend?: SecretBackend; env?: EnvBag; platform: string; dataDir: string; runner: ProcessRunner }): SecretProtector
  // explicit backend > REMOTERELAY_SECRET_BACKEND > (win32 ? dpapi : file); "safe_storage" is rejected here (desktop main provides it)
```

### 5.10 `ipc/` (Node)
```ts
resolveServiceIpcEndpoint(platform: string, env?: EnvBag): string
encodeIpcMessage(message: IpcMessage): string                                  // JSON + "\n"
parseIpcLine(line: string): { ok: true; message: IpcMessage } | { ok: false; error: IpcMessageOf<"error"> }
interface IpcConnectionInfo { transportId: string; agentId: string | null; role: IpcAgentRole | null }
class ServiceIpcServer {
  constructor(options: { endpoint: string; serviceVersion: string; capabilities: readonly string[];
    onCommand: (request: ServiceCommandRequest, connection: IpcConnectionInfo) => Promise<ServiceCommandResult>; logger?: Logger })
  start(): Promise<void>; stop(): Promise<void>
  broadcastEvent(event: DaemonEvent): void
  hasUserApp(): boolean
  requestUserApp(request: ServiceCommandRequest, timeoutMs?: number): Promise<ServiceCommandResult>
    // newest user_app connection; with no user app or on timeout it returns ok:false with errorCode "USER_SESSION_UNAVAILABLE"/"TIMEOUT", route service_proxy_user_app
  onConnectionChange(listener: (connections: IpcConnectionInfo[]) => void): () => void
}
class ServiceIpcClient {
  constructor(options: { endpoint: string; agentId: string; role: IpcAgentRole; appVersion: string;
    onProxyRequest?: UserAppProxyHandler; reconnectMs?: number; logger?: Logger })
  connect(): Promise<void>        // resolves on hello.ack; rejects on connection error (no auto-retry for the first connect)
  close(): Promise<void>
  readonly connected: boolean
  sendCommand(request: ServiceCommandRequest, timeoutMs?: number): Promise<ServiceCommandResult>
  onEvent(listener: (event: DaemonEvent) => void): () => void
  onStateChange(listener: (state: "connected" | "connecting" | "disconnected") => void): () => void
}
```
Server behaviour: one `readline` per socket. Invalid JSON gives `error{invalid_json}`, schema failure gives `error{invalid_message}`,
an ipcVersion other than 1 gives `unsupported_version`, and a handler throw gives `internal_error`. The connection stays open in all these cases.
Unix sockets: mkdir -p the parent and remove a stale socket before listen and after stop. Named pipes: no fs ops.

### 5.11 `integrations/` (Node)
```ts
class HomeAssistantBridgeServer {
  constructor(options: { host?: string; port: number; executeCommand: (request: ServiceCommandRequest) => Promise<ServiceCommandResult>;
    getDevice: () => Promise<HaDeviceResponse>; tokenStore?: SecureStore<{ tokenHashes: string[] }>; clock?: Clock; logger?: Logger; version?: string })
  start(): Promise<{ port: number }>; stop(): Promise<void>
  refreshPairingCode(): HomeAssistantBridgeStatus     // 6 random digits, TTL HA_PAIRING_CODE_TTL_SECONDS, single use
  status(): HomeAssistantBridgeStatus
}
createStubIntegrationAdapter(name: "homekit" | "matter", options?: { getConfig?: () => DesktopConfig | null }): IntegrationAdapter
class MockCameraAdapter implements CameraAdapter          // static 1x1 JPEG; records capture flags
class DryRunInputAdapter implements InputAdapter          // returns status "dry_run"; exposes calls[]
class ProcessInputAdapter implements InputAdapter         // win32: app/web_url via `cmd /c start "" <target>`, terminal_command via shell, keys via PowerShell WScript.Shell SendKeys (media keys by virtual-key char), uses injected ProcessRunner
class StaticMeetingPresenceProvider implements MeetingPresenceProvider   // settable; set(presence) emits change
class StubRtcSessionHandler implements RtcSessionHandler  // returns a syntactically valid recvonly->sendonly SDP answer marked "a=x-remoterelay-stub"
```
HA bridge: binds **127.0.0.1 only**. `/ha/v1/health` is unauthenticated; pairing exchange checks the code (constant time, single use,
TTL) and issues a 32-byte base64url token, storing only sha256(token). `/ha/v1/device` and `/ha/v1/commands` need Bearer.
Commands are validated with `HaCommandRequestSchema` and executed via `executeCommand` with origin `home_assistant`.
Body size limit 64 KiB. JSON errors use `{error, message}`. The `Host` header must name 127.0.0.1, localhost or [::1]
(otherwise 421, DNS-rebinding guard), and 5 wrong pairing codes burn the active code (brute-force guard) (T14).

## 6. Daemon (apps/daemon)
```ts
// apps/daemon/src/index.ts
export interface ServiceHostOptions {
  dataDir: string; apiBaseUrl: string; platform?: string; env?: EnvBag;
  ipcEndpoint?: string | null;          // null = no IPC server (embedded / tests); default resolveServiceIpcEndpoint
  haBridgePort?: number | null;         // null = disabled; 0 = ephemeral
  powerDryRun?: boolean;                // default resolvePowerDryRun(env)
  processRunner?: ProcessRunner; secretProtector?: SecretProtector; logger?: Logger; clock?: Clock;
  hostname?: string; macAddresses?: string[];   // overrides for tests
  mqttConnect?: MqttConnectFn; fetchImpl?: typeof fetch;
  alexaMapping?: AlexaMappingOptions;
  serviceVersion?: string;
  sensorPollSeconds?: number | null;    // null = sensor polling disabled (tests); default 60
  licenseRefreshMs?: number;            // default 15 min
}
export function createServiceHost(options: ServiceHostOptions): ServiceHostApi;
export function resolveServiceHostOptionsFromEnv(env: EnvBag, platform: string): ServiceHostOptions;
// apps/daemon/src/main.ts: CLI entry; SIGINT/SIGTERM → stop(); `--print-config`
```
Command pipeline (MQTT message to ack):
1. `decodeAlexaCommand(payload)` fails → ack `INVALID` (+ telemetry `ALEXA_MQTT_COMMAND_RESULT`).
2. `mapAlexaCommandToServiceCommand` gives `unsupported` → ack `UNSUPPORTED` with that errorCode.
3. `executeCommand({commandId, commandName, args, origin:"alexa_mqtt"})`:
   a. `classifyServiceCommand` → unsupported → `UNSUPPORTED`.
   b. `requiredFeatureForCommand` + `resolveLicenseState` (license fetched from cloud after `syncAuth`, refreshed every 15 min) → not allowed → `REJECTED`/`PLAN_REQUIRED`.
   c. args validated with `SERVICE_COMMAND_ARG_SCHEMAS` → invalid → `INVALID`.
   d. route `service`: power.* → `PowerController.execute(mode ?? resolvePowerActionForConfig(config))` → `SUCCEEDED` (dry_run counts as success) with `powerState {state:"off"}` (not dry-run) or the current state (dry-run), plus `publishPowerState`; `media.capture.devices.list`, `telemetry.*`, `integration.*` are handled locally.
   e. route `service_proxy_user_app`: in-process handler (attachUserApp) first, else `ipcServer.requestUserApp`; none → `FAILED`/`USER_SESSION_UNAVAILABLE`.
   f. route `control_plane`: config.get/patch/sync, integration.alexa.credentials.sync (=syncAuth), service.state.get, userapp.state.update.
      Args/data follow the shared control-plane schemas in service-ipc.ts (`config.sync` {config} -> {config}, `integration.reconcile`
      {force} -> {alexa}, `integration.alexa.credentials.sync` AuthSessionSync -> {signedIn, alexa}, `integration.homeassistant.pairing.refresh`
      {} -> {status}, `service.state.get` {} -> ServiceStateSnapshot).

Commands received over the IPC pipe/socket always run with origin `service_ipc`, whatever origin the peer declares (T14).
4. `buildAckFromServiceResult` → publish on `topics.ack`. Emit local `DaemonEvent` + telemetry `ALEXA_MQTT_COMMAND_RESULT`, and append to the audit trail.

Provisioning: `ensureAlexaProvisioned` loads credentials from `EncryptedJsonStore` (`<dataDir>/alexa-credentials.json`).
If they are missing or `force`, it calls `provisionAlexaDevice` (cooldown `DEFAULTS.provisioningCooldownMs` unless force), saves them, then starts `MqttRuntime`.
`syncAuth(null)` stops MQTT and deletes the credentials. The auth session is persisted encrypted at `<dataDir>/auth-session.json`, and a 401 triggers one refresh.
State changes become DaemonEvents (`ALEXA_MQTT_READY/OFFLINE/CLOSED/ERROR`) broadcast over IPC and published as telemetry.
Sensors: every `CONFIG_LIMITS.defaultSensorPollSeconds` (configurable via the options for tests) `SystemSensorProvider.readAll` → `publishSensors`.

## 7. Mock cloud (apps/mock-cloud)
```ts
export interface MockCloudOptions {
  host?: string;                // default 127.0.0.1
  httpPort?: number;            // default DEFAULTS.mockHttpPort; 0 = ephemeral
  mqttPort?: number;            // default DEFAULTS.mockMqttPort; 0 = ephemeral
  seedUsers?: Array<{ email: string; password: string; plan: KnownPlan; status?: SubscriptionStatus; expiresAt?: string | null }>;
  dataFile?: string | null;     // JSON persistence; null = in-memory
  tokenTtlSeconds?: number;     // default 3600
  logger?: Logger;
}
export interface MockCloudHandle {
  httpUrl: string; mqttUrl: string;
  close(): Promise<void>;
  publishCommand(deviceId: string, command: DevPublishCommandRequest): Promise<DevPublishCommandResponse>;
  waitForAck(deviceId: string, commandId: string, timeoutMs?: number): Promise<AlexaCommandAck>;
  listTelemetry(deviceId: string): TelemetryMessage[];
  setUserPlan(email: string, body: DevSetPlanRequest): void;
}
export function startMockCloud(options?: MockCloudOptions): Promise<MockCloudHandle>;
```
Default seed users (local test values, `.test` TLD): `demo@remoterelay.test` / `demo-password` (pro, active),
`free@remoterelay.test` / `free-password` (free), `ultimate@remoterelay.test` / `ultimate-password` (ultimate, active).
Routes: everything in `CLOUD_ROUTES` (node:http, no framework). Tokens are random opaque strings (no JWT).
Device code flow: `verificationUri = <httpUrl>/device`, and `approve` needs the bearer of a logged-in user.
Server-side enforcement: device upsert applies the `maxActiveDevices` window (`resolveDeviceActivation` semantics, reimplemented locally);
provision-intents returns 403 `PLAN_REQUIRED` if the plan is not paid-active, and 403 `DEVICE_DISABLED_BY_PLAN` for inactive devices.
Finalize: verifies the nonce, parses the CSR (node-forge) and signs it with an in-memory mock CA (generated at startup),
then returns `certificatePem`, `caPem`, `certificateArn: "arn:mock:iot:local:cert/<id>"`, `mqtt.endpoint = mqttUrl` (`mqtt://127.0.0.1:<port>`),
`clientId = "rr-<deviceId>"`, `username = clientId`, `password` (random, per device), and topics
`rr/v1/devices/<thingName>/{command,ack,telemetry}`, `thingName = "rr-thing-<deviceId>"`.
Broker (aedes over net): authenticate (username/password must match a provisioned device, clientId must match);
authorizeSubscribe only to the device's own command topic; authorizePublish only to its own ack/telemetry topics. Acks and telemetry
are recorded (validated with the shared schemas) and served by `/v1/dev/...` and `waitForAck`.
CLI: `src/cli/server.ts` (env ports, prints URLs and seed users) and `src/cli/send-command.ts`
(`--device <id> --action <alexa action> [--key] [--shortcut] [--source] [--camera] [--api] [--email --password] [--timeout]`
→ login → POST dev command → poll acks → print the ack JSON, exit 0 on SUCCEEDED else 1).

## 8. Desktop (apps/desktop)
- **main** (`src/main/**`, T11): `BrowserWindow` with `contextIsolation:true, sandbox:true, nodeIntegration:false`,
  CSP in index.html, `setWindowOpenHandler` → deny. Every `DESKTOP_INVOKE_CHANNELS` handler is registered (48) and validates the first
  arg with `DESKTOP_INVOKE_PAYLOAD_SCHEMAS`. On a handler error it returns `fail("INTERNAL_ERROR", msg)` (for ActionResult methods) or a safe default.
  Service connection: try `ServiceIpcClient` (role `user_app`) on `resolveServiceIpcEndpoint`. If that fails and
  `REMOTERELAY_EMBEDDED_SERVICE` ≠ "0", it runs `createServiceHost({ipcEndpoint:null, dataDir:<userData>/service, ...})` in-process and calls
  `attachUserApp(handler)`. The user-app proxy handler implements source.catalog.get/selection.get/set (config activeSourceId),
  remote.key.execute (`resolveRemoteBindingAction` → InputAdapter), ui.app.launch (`findActiveShortcut` → InputAdapter; the raw
  `{type, target}` form is always rejected with `ORIGIN_NOT_ALLOWED` on this path, because a proxied origin cannot be verified),
  media.camera.* / media.screen.* (CameraAdapter; rtc offer → renderer through `alexaRtcSessionCommand` and waits ≤15 s for
  `submitAlexaRtcSessionCommandResult`, falling back to `StubRtcSessionHandler`), meeting.presence.get.
  Auth: `authSignIn` uses password login against the mock, `authStart` uses the device-code flow (the code goes out as daemon event
  `AUTH_DEVICE_CODE_ISSUED` and the browser opens `verificationUriComplete`). Tokens go in `EncryptedJsonStore` with an Electron `safeStorage`
  protector (`SafeStorageSecretProtector`, implemented in main), falling back to `createSecretProtector`. After sign-in the app calls
  `syncAuth` on the service. Cloud sync: license + billing + devices → `subscriptionFieldsFromCloud` → config.
  Updates are simulated (`status:"disabled"` unless `REMOTERELAY_FAKE_UPDATE=1`). External links go to `<apiBaseUrl>/billing`,
  `/pricing`, `/legal#<section>`, `/apps/<platform>` via `shell.openExternal` (only http(s)).
  Build: `scripts/build-main.mjs` (esbuild bundles `src/main/main.ts` → `dist/main/main.cjs` and `src/preload/preload.ts` →
  `dist/preload/preload.cjs`, platform node, format cjs, external electron); `scripts/dev.mjs` (vite dev server + esbuild watch + electron).
- **preload** (`src/preload/preload.ts`, T11): builds `RemoteRelayDesktopApi` generically from the 3 channel maps.
- **renderer** (`src/renderer/**`, T09 shell then T12 features): React 18, Vite root `apps/desktop`, entry `index.html` →
  `src/renderer/main.tsx`. A bridge accessor `getDesktopApi()` returns `window.remoteRelayDesktop` or the in-memory
  `createMockDesktopApi()` (browser dev + tests). Tabs: Dashboard, My Computers, Integrations, Settings, Account.
  Radix primitives wrapped shadcn-style in `components/ui/*` (cva + clsx). Plain CSS with Tailwind-like utility classes
  and CSS variables (`src/renderer/styles.css`), light/dark via `prefers-color-scheme`. Plan gating uses
  `resolveLicenseState`/`isFeatureAllowed` from `@remoterelay/core/policy`. App lock uses `verifyAppLockPassword`.

## 9. Environment variables (`ENV_VARS`)

| Variable | Default | Used by |
|---|---|---|
| REMOTERELAY_API_BASE_URL | http://127.0.0.1:8790 | daemon, desktop, CLI |
| REMOTERELAY_DATA_DIR | per `resolveDataDir` | daemon, desktop |
| REMOTERELAY_LOG_LEVEL | info | all |
| REMOTERELAY_SERVICE_IPC_ENDPOINT | `\\.\pipe\remoterelay.service.v1` (win) | daemon, desktop |
| REMOTERELAY_EMBEDDED_SERVICE | 1 | desktop |
| REMOTERELAY_POWER_DRY_RUN | 1 (dry run) | daemon |
| REMOTERELAY_SECRET_BACKEND | dpapi (win) / file | daemon, desktop |
| REMOTERELAY_HA_BRIDGE_PORT | 8793 | daemon |
| REMOTERELAY_AUTH_CALLBACK_PORT | 8787 | desktop (reserved, browser flow) |
| REMOTERELAY_ALEXA_MQTT_KEEPALIVE_SECONDS | 60 (30–1200) | core/mqtt |
| REMOTERELAY_ALEXA_MQTT_RECONNECT_PERIOD_MS | 5000 (1000–60000) | core/mqtt |
| REMOTERELAY_ALEXA_MQTT_PUBLISH_TIMEOUT_MS | 500 (100–500) | core/mqtt |
| REMOTERELAY_MOCK_HTTP_PORT / _MQTT_PORT | 8790 / 1884 | mock-cloud |
| REMOTERELAY_MOCK_DATA_FILE | (in-memory) | mock-cloud |
| REMOTERELAY_FAKE_UPDATE | 0 | desktop (simulated updater) |

## 10. Data flows

**Login + provisioning**: renderer `authSignIn` → main `CloudApiClient.loginWithPassword` → tokens encrypted → `upsertDevice`
(cloudDeviceId, MACs) → `syncAuth` to the service → service `getLicense` → `ensureAlexaProvisioned`: `createProvisionIntent
{normalizedMac, hostFingerprint, idempotencyKey, keyAlgorithm:"RSA_2048"}` → `generateKeyAndCsr` → `finalize {nonce, csrPem}`
→ credentials (cert, CA, endpoint, clientId, topics) encrypted on disk → `MqttRuntime.start()`.

**Voice command**: mock `publishCommand` (simulates the Alexa Lambda) → broker → daemon `message` → decode → map → route →
execute (service / proxy / control) → ack on `topics.ack` (+ telemetry) → mock records it → `waitForAck`.

**Power on**: never via MQTT. The UI (My Computers) explains WoL; core provides `sendWakeOnLan` for another device to use.

## 11. Definition of done (per package)

- **shared**: done (architect). It typechecks, and the zod schemas match the TS types.
- **core**: every module in §5 is implemented with exactly the listed exports. `npx tsc -p packages/core/tsconfig.json` is clean.
  Each module has vitest tests covering its happy path and its rejection paths (decoder: every error code; routing: every table + prefix +
  power-on; licensing: plans × status × expiry × trial; provisioning: CSR parses and has the right subject, fingerprint is stable,
  the client against a stub fetch; MQTT runtime against an in-process aedes broker *or* a fake `MqttConnectFn`; IPC: round trip over a real pipe/socket,
  proxy request, invalid json; secrets: round trip + tamper detection; HA bridge: pairing + auth + command).
- **mock-cloud**: `startMockCloud()` boots on ephemeral ports. Tests cover login, device CRUD, plan enforcement, provision (CSR signed by
  the mock CA), broker ACL (a foreign topic is denied), and command → ack via a raw mqtt client. The CLI runs.
- **daemon**: `createServiceHost` matches `ServiceHostApi`. Tests use the mock cloud in-process: provision → connect → power.turn_off dry-run ack;
  IPC user-app proxy round trip. `npm run daemon` starts against a running mock cloud.
- **desktop**: `tsc -p tsconfig.json` and `tsc -p tsconfig.renderer.json` are clean. `npm run build` produces dist (no Electron launch needed
  for review). The preload exposes all 48 methods + 8 `on*` + 2 send. Renderer logic tests (i18n parity, plan gating, app lock, mock bridge) pass.
- **e2e**: `tests/e2e/*.e2e.test.ts` pass with `npx vitest run tests/e2e`.

## 12. Design decisions (documented, not bugs)

1. Tokens are never stored in the config file (`AuthState` has no tokens); they live in an encrypted store.
2. MQTT uses QoS 1 for the command subscription and publishes, to make the local e2e deterministic.
3. `endpoint` in credentials is a full URL (allows `mqtt://` for the mock broker); the mock broker uses username/password instead of mTLS.
4. App lock uses PBKDF2 (WebCrypto) and is documented as a UI lock, not a security boundary.
5. `remote.key`/`shortcut.run` over Alexa are NOT_IMPLEMENTED by default, with opt-in `extendedRouting`.
6. Auth uses the mock's password and device-code flows. There is no hosted sign-in UI (the loopback port is reserved only).
7. Ack status for commands the service-owned runtime does not implement is `UNSUPPORTED` with `errorCode` `NOT_IMPLEMENTED`.
   `ACK_STATUSES` keeps the five statuses of the shared schema.
8. **Power from the desktop UI has no dedicated IPC method.** The Dashboard power buttons call
   `testRemoteBinding({actionType:"system_default", systemPowerAction})`. Main turns that into the service command
   `power.off {mode}`, so it goes through routing, the `remote_shutdown` plan gate and the dry-run-capable `PowerController`, exactly
   like an Alexa power-off. This is intentional and covered by controller tests.
9. Every camera/screen command (including the default webcam) is proxied to the user app. There is no ffmpeg dependency.
10. Licensing ignores `subscriptionActive` when the status is not `active`/`trialing` (fail closed).
11. Security hardening: IPC origins are not trusted; raw `ui.app.launch` targets are refused on
    the service path; a standalone service does not run custom-sensor shell commands; DPAPI input goes over stdin; plaintext MQTT
    is only allowed to a loopback broker; the HA bridge checks the Host header and limits pairing-code guesses.
12. `ALEXA_ACTIVE_SOURCE_CHANGED` and `CAMERA_CAPTURE_SWITCH_CHANGED` exist in `TELEMETRY_EVENT_TYPES` but are not emitted yet.
13. The review report is `docs/REVIEW.md`.
