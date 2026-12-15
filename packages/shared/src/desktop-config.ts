import { z } from "zod";

/* ------------------------------------------------------------------ */
/* Enumerations                                                        */
/* ------------------------------------------------------------------ */

export const SUBSCRIPTION_PLANS = ["unknown", "free", "pro", "ultimate"] as const;
export type SubscriptionPlan = (typeof SUBSCRIPTION_PLANS)[number];
export const SubscriptionPlanSchema = z.enum(SUBSCRIPTION_PLANS);

/** Plans that are actually sellable (excludes "unknown"). */
export const KNOWN_PLANS = ["free", "pro", "ultimate"] as const;
export type KnownPlan = (typeof KNOWN_PLANS)[number];

export const SUBSCRIPTION_STATUSES = [
  "unknown",
  "active",
  "trialing",
  "expired",
  "canceled",
  "past_due",
  "unpaid",
  "incomplete",
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];
export const SubscriptionStatusSchema = z.enum(SUBSCRIPTION_STATUSES);

export const REMOTE_KEY_DEFINITIONS = [
  { keyId: "power_toggle", label: "Power" },
  { keyId: "home", label: "Home" },
  { keyId: "back", label: "Back" },
  { keyId: "previous_track", label: "Previous" },
  { keyId: "play_pause", label: "Play/Pause" },
  { keyId: "next_track", label: "Next" },
  { keyId: "info", label: "Info" },
  { keyId: "mute_toggle", label: "Mute" },
  { keyId: "ok", label: "OK" },
  { keyId: "up", label: "Up" },
  { keyId: "down", label: "Down" },
  { keyId: "left", label: "Left" },
  { keyId: "right", label: "Right" },
  { keyId: "vol_up", label: "Vol +" },
  { keyId: "vol_down", label: "Vol -" },
  { keyId: "channel_up", label: "Channel +" },
  { keyId: "channel_down", label: "Channel -" },
  { keyId: "num_1", label: "1" },
  { keyId: "num_2", label: "2" },
  { keyId: "num_3", label: "3" },
  { keyId: "num_4", label: "4" },
  { keyId: "num_5", label: "5" },
  { keyId: "num_6", label: "6" },
  { keyId: "num_7", label: "7" },
  { keyId: "num_8", label: "8" },
  { keyId: "num_9", label: "9" },
  { keyId: "num_0", label: "0" },
] as const;
export type RemoteKeyId = (typeof REMOTE_KEY_DEFINITIONS)[number]["keyId"];
export const REMOTE_KEY_IDS = REMOTE_KEY_DEFINITIONS.map((definition) => definition.keyId) as readonly RemoteKeyId[];

/** Extra key ids accepted from Alexa remote.key (aliases surfaced in the UI copy). */
export const EXTRA_REMOTE_KEY_ALIASES = ["exit", "input", "source", "stop"] as const;

export const REMOTE_ACTION_TYPES = ["system_default", "app", "web_url", "shortcut", "terminal_command", "nothing"] as const;
export type RemoteActionType = (typeof REMOTE_ACTION_TYPES)[number];
export const RemoteActionTypeSchema = z.enum(REMOTE_ACTION_TYPES);

export const SHORTCUT_APP_TYPES = ["app", "web_url", "shortcut", "terminal_command", "nothing"] as const;
export type ShortcutAppType = (typeof SHORTCUT_APP_TYPES)[number];
export const ShortcutAppTypeSchema = z.enum(SHORTCUT_APP_TYPES);

export const POWER_ACTIONS = ["shutdown", "hibernate", "suspend"] as const;
export type PowerAction = (typeof POWER_ACTIONS)[number];
export const PowerActionSchema = z.enum(POWER_ACTIONS);
export const DEFAULT_POWER_ACTION: PowerAction = "shutdown";

export const SENSOR_CATEGORIES = ["binary", "number", "camera"] as const;
export type SensorCategory = (typeof SENSOR_CATEGORIES)[number];

export const PREDEFINED_SENSOR_DEFINITIONS = [
  { id: "meeting_presence", category: "binary" },
  { id: "cpu_usage_percent", category: "number" },
  { id: "gpu_usage_percent", category: "number" },
  { id: "ram_usage_percent", category: "number" },
  { id: "disk_free_percent", category: "number" },
  { id: "computer_screen", category: "camera" },
  { id: "computer_webcam", category: "camera" },
] as const;
export type PredefinedSensorId = (typeof PREDEFINED_SENSOR_DEFINITIONS)[number]["id"];

export const CUSTOM_SENSOR_TYPES = ["binary", "number", "doorbell"] as const;
export type CustomSensorType = (typeof CUSTOM_SENSOR_TYPES)[number];

export const MATTER_MODES = ["remote", "switches"] as const;
export type MatterMode = (typeof MATTER_MODES)[number];

export const ALEXA_DISPLAY_CATEGORIES = ["fan", "computer", "switch"] as const;
export type AlexaDisplayCategory = (typeof ALEXA_DISPLAY_CATEGORIES)[number];
export const DEFAULT_ALEXA_DISPLAY_CATEGORY: AlexaDisplayCategory = "fan";

export const CLOUD_PLATFORMS = ["windows", "macos", "linux"] as const;
export type CloudPlatform = (typeof CLOUD_PLATFORMS)[number];
export const CloudPlatformSchema = z.enum(CLOUD_PLATFORMS);

/* ------------------------------------------------------------------ */
/* Sub-schemas                                                         */
/* ------------------------------------------------------------------ */

/** Tokens are NOT stored in the config file in the rebuild; see AuthTokens (encrypted store). */
export const AuthStateSchema = z.object({
  provider: z.string(),
  isAuthenticated: z.boolean(),
  userEmail: z.string(),
  sessionExpiresAt: z.string(),
  legalAcceptedAt: z.string(),
  legalAcceptedVersion: z.string(),
});
export type AuthState = z.infer<typeof AuthStateSchema>;

export const AuthTokensSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string(),
  idToken: z.string(),
  tokenType: z.string(),
  scope: z.string(),
  expiresAt: z.string(),
});
export type AuthTokens = z.infer<typeof AuthTokensSchema>;

export const SubscriptionTrialSchema = z.object({
  kind: z.string().min(1),
  active: z.boolean(),
  startedAt: z.string().nullable(),
  endsAt: z.string().nullable(),
  remainingSeconds: z.number().int().nonnegative().nullable(),
  basePlan: SubscriptionPlanSchema,
});
export type SubscriptionTrial = z.infer<typeof SubscriptionTrialSchema>;

export const DaemonSettingsSchema = z.object({
  launchAtStartup: z.boolean(),
  startMinimized: z.boolean(),
  closeToTray: z.boolean(),
  checkForUpdatesOnStartup: z.boolean(),
  preferBetaUpdates: z.boolean(),
  firstLaunchCompleted: z.boolean(),
  appLockEnabled: z.boolean(),
  /** base64; empty when lock disabled */
  appLockSalt: z.string(),
  /** base64 PBKDF2 output; empty when lock disabled */
  appLockHash: z.string(),
  /** UI locale, one of SUPPORTED_LOCALES */
  language: z.string(),
});
export type DaemonSettings = z.infer<typeof DaemonSettingsSchema>;

export const CloudDeviceSchema = z.object({
  id: z.string().min(1),
  displayName: z.string(),
  platform: CloudPlatformSchema,
  localIp: z.string().nullable(),
  macAddresses: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
  isActive: z.boolean(),
  activationRank: z.number().int().positive().nullable(),
  maxActiveDevices: z.number().int().positive(),
  disabledReason: z.string().nullable(),
});
export type CloudDevice = z.infer<typeof CloudDeviceSchema>;

export const RemoteSourceOverrideSchema = z.object({
  sourceId: z.number().int().positive(),
  actionType: RemoteActionTypeSchema,
  payload: z.string(),
});
export type RemoteSourceOverride = z.infer<typeof RemoteSourceOverrideSchema>;

export const RemoteBindingSchema = z.object({
  keyId: z.string().min(1),
  label: z.string(),
  actionType: RemoteActionTypeSchema,
  payload: z.string(),
  sourceOverrides: z.array(RemoteSourceOverrideSchema),
  /** only on keyId "power_toggle" */
  systemPowerAction: PowerActionSchema.optional(),
});
export type RemoteBinding = z.infer<typeof RemoteBindingSchema>;

export const ShortcutAppSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: ShortcutAppTypeSchema,
  target: z.string(),
});
export type ShortcutApp = z.infer<typeof ShortcutAppSchema>;

export const SourcePreviewSchema = z.object({
  sourceId: z.number().int().positive(),
  sourceName: z.string(),
  /** "system_default" for sourceId 1, otherwise the ShortcutAppType of the origin shortcut */
  sourceType: z.string(),
  originShortcutId: z.string().nullable(),
  locked: z.boolean(),
});
export type SourcePreview = z.infer<typeof SourcePreviewSchema>;

const SensorBaseSchema = z.object({
  id: z.string(),
  category: z.enum(SENSOR_CATEGORIES),
  enabled: z.boolean(),
  pollIntervalSeconds: z.number().int().positive(),
});

export const PredefinedSensorsSchema = z.object({
  meeting_presence: SensorBaseSchema.extend({ shareTitle: z.boolean().optional() }),
  cpu_usage_percent: SensorBaseSchema,
  gpu_usage_percent: SensorBaseSchema,
  ram_usage_percent: SensorBaseSchema,
  disk_free_percent: SensorBaseSchema,
  computer_screen: SensorBaseSchema.extend({
    captureEnabled: z.boolean(),
    screenDeviceId: z.string(),
  }),
  computer_webcam: SensorBaseSchema.extend({
    captureEnabled: z.boolean(),
    webcamDeviceId: z.string(),
    microphoneDeviceId: z.string(),
  }),
});
export type PredefinedSensors = z.infer<typeof PredefinedSensorsSchema>;

export const CustomSensorSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  sensorType: z.enum(CUSTOM_SENSOR_TYPES),
  command: z.string().min(1),
  pollIntervalSeconds: z.number().int().positive(),
  enabled: z.boolean(),
});
export type CustomSensor = z.infer<typeof CustomSensorSchema>;

export const SensorsConfigSchema = z.object({
  predefined: PredefinedSensorsSchema,
  custom: z.array(CustomSensorSchema),
});
export type SensorsConfig = z.infer<typeof SensorsConfigSchema>;

export const DoorbellConfigSchema = z.object({
  enabled: z.boolean(),
  /** never "system_default" */
  actionType: RemoteActionTypeSchema,
  payload: z.string(),
});
export type DoorbellConfig = z.infer<typeof DoorbellConfigSchema>;

export const HomeKitIdentitySchema = z.object({
  /** "AA:BB:CC:DD:EE:FF" */
  username: z.string(),
  /** "123-45-678" */
  pincode: z.string(),
  /** 4 chars [A-Z0-9] */
  setupId: z.string(),
  generatedAt: z.string(),
});
export type HomeKitIdentity = z.infer<typeof HomeKitIdentitySchema>;

export const EcosystemSchema = z.object({
  appleHome: z.boolean(),
  homeAssistant: z.boolean(),
  mobileApp: z.boolean(),
  alexa: z.boolean(),
  matter: z.boolean(),
});
export type Ecosystem = z.infer<typeof EcosystemSchema>;

/* ------------------------------------------------------------------ */
/* Desktop config (persisted JSON in <dataDir>/desktop-config.json)    */
/* ------------------------------------------------------------------ */

export const DesktopConfigSchema = z.object({
  schemaVersion: z.literal(1),
  cloudDeviceId: z.string().min(1),
  cloudDevices: z.array(CloudDeviceSchema),
  deviceLabel: z.string(),
  homeKitDeviceName: z.string(),
  macAddresses: z.array(z.string()),
  macAddressesInitialized: z.boolean(),
  ecosystem: EcosystemSchema,
  matter: z.object({ mode: z.enum(MATTER_MODES) }),
  alexa: z.object({ displayCategory: z.enum(ALEXA_DISPLAY_CATEGORIES) }),
  compatibility: z.object({
    appleHomePowerOnSupported: z.boolean(),
    powerOnRecommendedEcosystems: z.array(z.string()),
  }),
  auth: AuthStateSchema,
  subscriptionActive: z.boolean(),
  subscriptionPlan: SubscriptionPlanSchema,
  subscriptionEffectivePlan: SubscriptionPlanSchema,
  subscriptionStatus: SubscriptionStatusSchema,
  subscriptionExpiresAt: z.string().nullable(),
  subscriptionTrial: SubscriptionTrialSchema.nullable(),
  maxCustomSources: z.number().int().positive(),
  updateAvailable: z.boolean(),
  homeKitIdentity: HomeKitIdentitySchema,
  daemonSettings: DaemonSettingsSchema,
  sensors: SensorsConfigSchema,
  doorbell: DoorbellConfigSchema,
  remoteBindings: z.array(RemoteBindingSchema),
  shortcutsApps: z.array(ShortcutAppSchema),
  homeKitSourcesPreview: z.array(SourcePreviewSchema),
  /** currently selected input source (1 = default) */
  activeSourceId: z.number().int().positive(),
  updatedAt: z.string(),
});
export type DesktopConfig = z.infer<typeof DesktopConfigSchema>;

/**
 * Fields the renderer is allowed to change through desktop:saveConfig.
 * Everything else (auth, subscription*, cloudDevices, homeKitIdentity, cloudDeviceId, ...) is
 * owned by main/service and silently ignored if present in a draft.
 */
export const RENDERER_EDITABLE_CONFIG_KEYS = [
  "deviceLabel",
  "homeKitDeviceName",
  "macAddresses",
  "ecosystem",
  "matter",
  "alexa",
  "daemonSettings",
  "sensors",
  "doorbell",
  "remoteBindings",
  "shortcutsApps",
  "activeSourceId",
] as const;
export type RendererEditableConfigKey = (typeof RENDERER_EDITABLE_CONFIG_KEYS)[number];

/** Draft accepted by desktop:saveConfig. Values are re-normalized by core/policy. */
export const DesktopConfigDraftSchema = DesktopConfigSchema.pick({
  deviceLabel: true,
  homeKitDeviceName: true,
  macAddresses: true,
  ecosystem: true,
  matter: true,
  alexa: true,
  daemonSettings: true,
  sensors: true,
  doorbell: true,
  remoteBindings: true,
  shortcutsApps: true,
  activeSourceId: true,
}).partial();
export type DesktopConfigDraft = z.infer<typeof DesktopConfigDraftSchema>;
