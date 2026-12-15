/** Product-wide constants, limits, defaults and environment variable names. */

export const PRODUCT_NAME = "RemoteRelay";
export const SCHEMA_VERSION = 1 as const;
export const IPC_VERSION = 1 as const;

/** Limits applied by the Alexa MQTT command sanitizer (core/alexa). */
export const COMMAND_LIMITS = {
  maxMetaDepth: 4,
  maxMetaKeys: 32,
  maxMetaItems: 32,
  maxTextLength: 1024,
  maxMetaKeyLength: 80,
  maxActionLength: 64,
  maxCommandIdLength: 160,
  maxTokenLength: 256,
  maxRequestedByLength: 120,
  maxKeyIdLength: 120,
  maxShortcutIdLength: 120,
  maxCameraIdLength: 120,
  maxSessionIdLength: 160,
  maxSnapshotBase64Length: 96 * 1024,
  maxSdpLength: 64 * 1024,
  maxAckStdLength: 512,
  maxAckErrorCodeLength: 80,
  maxAckErrorMessageLength: 256,
} as const;

/** MQTT runtime tuning; env overrides are clamped to [min, max]. */
export const MQTT_RUNTIME_LIMITS = {
  keepaliveSeconds: { default: 60, min: 30, max: 1200 },
  reconnectPeriodMs: { default: 5000, min: 1000, max: 60000 },
  publishTimeoutMs: { default: 500, min: 100, max: 500 },
} as const;

/** Desktop config limits (core/policy normalizer). */
export const CONFIG_LIMITS = {
  maxPayloadLength: 300,
  maxDisplayNameLength: 80,
  maxMacAddresses: 32,
  maxEmailLength: 160,
  maxCustomSensors: 5,
  maxSensorCommandLength: 500,
  minPredefinedSensorPollSeconds: 60,
  minCustomSensorPollSeconds: 60,
  minDoorbellPollSeconds: 2,
  defaultSensorPollSeconds: 60,
  maxSensorPollSeconds: 86_400,
  maxCloudDevices: 32,
  maxEventHistory: 200,
  maxAuditEntries: 500,
} as const;

/** Custom input sources ("shortcutsApps") allowed per plan. */
export const SOURCE_LIMITS = {
  defaultMaxCustomSources: 20,
  ultimateMaxCustomSources: 40,
  maxStoredCustomSources: 40,
  /** sourceId 1 is always the locked "Default Source". Custom sources start at 2. */
  defaultSourceId: 1,
} as const;

/** App lock (client-side UI lock, NOT a security boundary). Implemented with WebCrypto PBKDF2. */
export const APP_LOCK = {
  minPasswordLength: 6,
  kdf: "PBKDF2",
  hash: "SHA-256",
  iterations: 210_000,
  saltBytes: 16,
  keyBytes: 32,
} as const;

/** Free users can start a one-off Pro trial of this length. */
export const PRO_TRIAL_DURATION_SECONDS = 2 * 60 * 60;

/** Defaults for the local, offline development topology. */
export const DEFAULTS = {
  apiBaseUrl: "http://127.0.0.1:8790",
  mockHttpPort: 8790,
  mockMqttPort: 1884,
  haBridgeHost: "127.0.0.1",
  haBridgePort: 8793,
  authCallbackPort: 8787,
  serviceIpcEndpointWindows: "\\\\.\\pipe\\remoterelay.service.v1",
  serviceIpcEndpointLinux: "/run/remoterelay/service.sock",
  serviceIpcEndpointDarwin: "/var/run/remoterelay/service.sock",
  ipcRequestTimeoutMs: 10_000,
  proxyRequestTimeoutMs: 15_000,
  provisioningCooldownMs: 30_000,
  mockSeedUserEmail: "demo@remoterelay.test",
  mockSeedUserPassword: "demo-password",
} as const;

/** Every environment variable the rebuild reads. Nothing else may read process.env directly. */
export const ENV_VARS = {
  API_BASE_URL: "REMOTERELAY_API_BASE_URL",
  DATA_DIR: "REMOTERELAY_DATA_DIR",
  LOG_LEVEL: "REMOTERELAY_LOG_LEVEL",
  SERVICE_IPC_ENDPOINT: "REMOTERELAY_SERVICE_IPC_ENDPOINT",
  EMBEDDED_SERVICE: "REMOTERELAY_EMBEDDED_SERVICE",
  POWER_DRY_RUN: "REMOTERELAY_POWER_DRY_RUN",
  SECRET_BACKEND: "REMOTERELAY_SECRET_BACKEND",
  HA_BRIDGE_PORT: "REMOTERELAY_HA_BRIDGE_PORT",
  AUTH_CALLBACK_PORT: "REMOTERELAY_AUTH_CALLBACK_PORT",
  MQTT_KEEPALIVE_SECONDS: "REMOTERELAY_ALEXA_MQTT_KEEPALIVE_SECONDS",
  MQTT_RECONNECT_PERIOD_MS: "REMOTERELAY_ALEXA_MQTT_RECONNECT_PERIOD_MS",
  MQTT_PUBLISH_TIMEOUT_MS: "REMOTERELAY_ALEXA_MQTT_PUBLISH_TIMEOUT_MS",
  MOCK_HTTP_PORT: "REMOTERELAY_MOCK_HTTP_PORT",
  MOCK_MQTT_PORT: "REMOTERELAY_MOCK_MQTT_PORT",
  MOCK_DATA_FILE: "REMOTERELAY_MOCK_DATA_FILE",
  FAKE_UPDATE: "REMOTERELAY_FAKE_UPDATE",
} as const;
export type EnvVarName = (typeof ENV_VARS)[keyof typeof ENV_VARS];

/** Minimal env bag type so shared/core never depend on NodeJS.ProcessEnv. */
export type EnvBag = Readonly<Record<string, string | undefined>>;

/** Secret protector backends selectable via REMOTERELAY_SECRET_BACKEND. */
export const SECRET_BACKENDS = ["dpapi", "safe_storage", "file", "plaintext_test"] as const;
export type SecretBackend = (typeof SECRET_BACKENDS)[number];
