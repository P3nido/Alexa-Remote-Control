import {
  ALEXA_DISPLAY_CATEGORIES,
  CONFIG_LIMITS,
  CUSTOM_SENSOR_TYPES,
  DEFAULT_POWER_ACTION,
  DesktopConfigDraftSchema,
  CloudDeviceSchema,
  HomeKitIdentitySchema,
  MATTER_MODES,
  POWER_ACTIONS,
  REMOTE_ACTION_TYPES,
  REMOTE_KEY_DEFINITIONS,
  RENDERER_EDITABLE_CONFIG_KEYS,
  SHORTCUT_APP_TYPES,
  SOURCE_LIMITS,
  SUBSCRIPTION_PLANS,
  SUBSCRIPTION_STATUSES,
  SUPPORTED_LOCALES,
  SubscriptionTrialSchema,
  clampInteger,
  isRecord,
  normalizeIsoDate,
  normalizeMacAddressList,
  normalizePositiveInteger,
  sanitizeText,
  toBoolean,
  type CloudDevice,
  type CustomSensor,
  type DesktopConfig,
  type DoorbellConfig,
  type HomeKitIdentity,
  type PowerAction,
  type RemoteActionType,
  type RemoteBinding,
  type RemoteSourceOverride,
  type SensorsConfig,
  type ShortcutApp,
  type SubscriptionPlan,
  type SubscriptionStatus,
} from "@remoterelay/shared";
import { resolveMaxCustomSources } from "./licensing.js";
import { buildSourcesPreview } from "./sources.js";

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function pick<T extends string>(values: readonly T[], raw: unknown, fallback: T): T {
  return typeof raw === "string" && (values as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

function randomChars(alphabet: string, length: number, random: () => number): string {
  let out = "";
  for (let index = 0; index < length; index += 1) {
    const value = Math.min(0.999999999, Math.max(0, random()));
    out += alphabet.charAt(Math.floor(value * alphabet.length));
  }
  return out;
}

const TRIVIAL_PINCODES: ReadonlySet<string> = new Set([
  "000-00-000",
  "111-11-111",
  "222-22-222",
  "333-33-333",
  "444-44-444",
  "555-55-555",
  "666-66-666",
  "777-77-777",
  "888-88-888",
  "999-99-999",
  "123-45-678",
  "876-54-321",
]);

const USERNAME_PATTERN = /^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/;
const PINCODE_PATTERN = /^\d{3}-\d{2}-\d{3}$/;
const SETUP_ID_PATTERN = /^[A-Z0-9]{4}$/;

function generateHomeKitIdentity(now: Date, random: () => number): HomeKitIdentity {
  const pairs: string[] = [];
  for (let index = 0; index < 6; index += 1) {
    pairs.push(randomChars("0123456789ABCDEF", 2, random));
  }
  const digits = randomChars("0123456789", 8, random);
  let pincode = `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5, 8)}`;
  if (TRIVIAL_PINCODES.has(pincode)) {
    // Deterministic escape (a constant `random` would otherwise loop forever): bump the last digit.
    const last = (Number(pincode.slice(-1)) + 3) % 10;
    pincode = `${pincode.slice(0, -1)}${last}`;
  }
  return {
    username: pairs.join(":"),
    pincode,
    setupId: randomChars("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", 4, random),
    generatedAt: now.toISOString(),
  };
}

function normalizeHomeKitIdentity(raw: unknown, now: Date, random: () => number): HomeKitIdentity {
  if (isRecord(raw)) {
    const username = sanitizeText(raw["username"], 17).toUpperCase();
    const pincode = sanitizeText(raw["pincode"], 10);
    const setupId = sanitizeText(raw["setupId"], 4).toUpperCase();
    if (
      USERNAME_PATTERN.test(username) &&
      PINCODE_PATTERN.test(pincode) &&
      !TRIVIAL_PINCODES.has(pincode) &&
      SETUP_ID_PATTERN.test(setupId)
    ) {
      return {
        username,
        pincode,
        setupId,
        generatedAt: normalizeIsoDate(raw["generatedAt"]) ?? now.toISOString(),
      };
    }
  }
  return generateHomeKitIdentity(now, random);
}

/* ------------------------------------------------------------------ */
/* Defaults                                                            */
/* ------------------------------------------------------------------ */

export function createDefaultRemoteBindings(): RemoteBinding[] {
  return REMOTE_KEY_DEFINITIONS.map((definition) => {
    const binding: RemoteBinding = {
      keyId: definition.keyId,
      label: definition.label,
      actionType: "system_default",
      payload: "",
      sourceOverrides: [],
    };
    if (definition.keyId === "power_toggle") {
      binding.systemPowerAction = DEFAULT_POWER_ACTION;
    }
    return binding;
  });
}

export function createDefaultShortcutsApps(): ShortcutApp[] {
  return [
    { id: "default-spotify-app", name: "Launch Spotify", type: "app", target: "Spotify" },
    { id: "default-task-manager", name: "Open Monitoring", type: "terminal_command", target: "taskmgr" },
  ];
}

function defaultSensors(): SensorsConfig {
  const base = { enabled: false, pollIntervalSeconds: CONFIG_LIMITS.defaultSensorPollSeconds } as const;
  return {
    predefined: {
      meeting_presence: { id: "meeting_presence", category: "binary", ...base },
      cpu_usage_percent: { id: "cpu_usage_percent", category: "number", ...base },
      gpu_usage_percent: { id: "gpu_usage_percent", category: "number", ...base },
      ram_usage_percent: { id: "ram_usage_percent", category: "number", ...base },
      disk_free_percent: { id: "disk_free_percent", category: "number", ...base },
      computer_screen: {
        id: "computer_screen",
        category: "camera",
        ...base,
        captureEnabled: true,
        screenDeviceId: "default",
      },
      computer_webcam: {
        id: "computer_webcam",
        category: "camera",
        ...base,
        captureEnabled: true,
        webcamDeviceId: "default",
        microphoneDeviceId: "default",
      },
    },
    custom: [],
  };
}

function buildDefaultConfig(now: Date, cloudDeviceId: string | undefined, random: () => number): DesktopConfig {
  const shortcutsApps = createDefaultShortcutsApps();
  const maxSources = SOURCE_LIMITS.defaultMaxCustomSources;
  return {
    schemaVersion: 1,
    cloudDeviceId: cloudDeviceId?.trim() || `current-pc-${randomChars("0123456789abcdefghijklmnopqrstuvwxyz", 8, random)}`,
    cloudDevices: [],
    deviceLabel: "Current PC",
    homeKitDeviceName: "Current PC",
    macAddresses: [],
    macAddressesInitialized: false,
    ecosystem: { appleHome: true, homeAssistant: false, mobileApp: false, alexa: false, matter: false },
    matter: { mode: "remote" },
    alexa: { displayCategory: "fan" },
    compatibility: {
      appleHomePowerOnSupported: false,
      powerOnRecommendedEcosystems: ["homeAssistant", "alexa"],
    },
    auth: {
      provider: "remoterelay-mock",
      isAuthenticated: false,
      userEmail: "",
      sessionExpiresAt: "",
      legalAcceptedAt: "",
      legalAcceptedVersion: "",
    },
    subscriptionActive: false,
    subscriptionPlan: "unknown",
    subscriptionEffectivePlan: "unknown",
    subscriptionStatus: "unknown",
    subscriptionExpiresAt: null,
    subscriptionTrial: null,
    maxCustomSources: maxSources,
    updateAvailable: false,
    homeKitIdentity: generateHomeKitIdentity(now, random),
    daemonSettings: {
      launchAtStartup: true,
      startMinimized: true,
      closeToTray: true,
      checkForUpdatesOnStartup: true,
      preferBetaUpdates: false,
      firstLaunchCompleted: false,
      appLockEnabled: false,
      appLockSalt: "",
      appLockHash: "",
      language: "en",
    },
    sensors: defaultSensors(),
    doorbell: { enabled: false, actionType: "nothing", payload: "" },
    remoteBindings: createDefaultRemoteBindings(),
    shortcutsApps,
    homeKitSourcesPreview: buildSourcesPreview(shortcutsApps, maxSources),
    activeSourceId: SOURCE_LIMITS.defaultSourceId,
    updatedAt: now.toISOString(),
  };
}

export function createDefaultDesktopConfig(
  options: { now?: Date; cloudDeviceId?: string; random?: () => number } = {},
): DesktopConfig {
  return buildDefaultConfig(options.now ?? new Date(), options.cloudDeviceId, options.random ?? Math.random);
}

/* ------------------------------------------------------------------ */
/* Normalization                                                       */
/* ------------------------------------------------------------------ */

/** system_default/nothing carry no payload; other types need one or fall back to system_default. */
function normalizeAction(
  rawType: unknown,
  rawPayload: unknown,
  fallbackType: RemoteActionType,
  allowSystemDefault: boolean,
): { actionType: RemoteActionType; payload: string } {
  let actionType = pick(REMOTE_ACTION_TYPES, rawType, fallbackType);
  if (actionType === "system_default" && !allowSystemDefault) {
    actionType = "nothing";
  }
  if (actionType === "system_default" || actionType === "nothing") {
    return { actionType, payload: "" };
  }
  const payload = sanitizeText(rawPayload, CONFIG_LIMITS.maxPayloadLength);
  if (!payload) {
    return { actionType: allowSystemDefault ? "system_default" : "nothing", payload: "" };
  }
  return { actionType, payload };
}

function normalizeOverrides(raw: unknown): RemoteSourceOverride[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<number>();
  const overrides: RemoteSourceOverride[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) {
      continue;
    }
    const sourceId = normalizePositiveInteger(entry["sourceId"]);
    if (sourceId === null || seen.has(sourceId)) {
      continue;
    }
    seen.add(sourceId);
    const action = normalizeAction(entry["actionType"], entry["payload"], "system_default", true);
    overrides.push({ sourceId, ...action });
  }
  return overrides;
}

function normalizeRemoteBindings(raw: unknown): RemoteBinding[] {
  const byKey = new Map<string, Record<string, unknown>>();
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (isRecord(entry) && typeof entry["keyId"] === "string") {
        const keyId = entry["keyId"].trim();
        if (!byKey.has(keyId)) {
          byKey.set(keyId, entry);
        }
      }
    }
  }
  return REMOTE_KEY_DEFINITIONS.map((definition) => {
    const entry = byKey.get(definition.keyId);
    const action = normalizeAction(entry?.["actionType"], entry?.["payload"], "system_default", true);
    const binding: RemoteBinding = {
      keyId: definition.keyId,
      label: definition.label,
      ...action,
      sourceOverrides: normalizeOverrides(entry?.["sourceOverrides"]),
    };
    if (definition.keyId === "power_toggle") {
      binding.systemPowerAction = pick(POWER_ACTIONS, entry?.["systemPowerAction"], DEFAULT_POWER_ACTION);
    }
    return binding;
  });
}

function normalizeShortcuts(raw: unknown, fallback: ShortcutApp[]): ShortcutApp[] {
  if (!Array.isArray(raw)) {
    return fallback;
  }
  const seen = new Set<string>();
  const shortcuts: ShortcutApp[] = [];
  for (const entry of raw) {
    if (!isRecord(entry) || shortcuts.length >= SOURCE_LIMITS.maxStoredCustomSources) {
      continue;
    }
    const id = sanitizeText(entry["id"], CONFIG_LIMITS.maxDisplayNameLength);
    const name = sanitizeText(entry["name"], CONFIG_LIMITS.maxDisplayNameLength);
    const type = pick(SHORTCUT_APP_TYPES, entry["type"], "nothing");
    const target = type === "nothing" ? "" : sanitizeText(entry["target"], CONFIG_LIMITS.maxPayloadLength);
    if (!id || !name || seen.has(id) || (type !== "nothing" && !target)) {
      continue;
    }
    seen.add(id);
    shortcuts.push({ id, name, type, target });
  }
  return shortcuts;
}

function pollSeconds(raw: unknown, min: number): number {
  return clampInteger(raw, Math.max(min, CONFIG_LIMITS.defaultSensorPollSeconds), min, CONFIG_LIMITS.maxSensorPollSeconds);
}

function normalizeSensors(raw: unknown): SensorsConfig {
  const defaults = defaultSensors();
  const source = isRecord(raw) ? raw : {};
  const predefinedRaw = isRecord(source["predefined"]) ? source["predefined"] : {};
  const min = CONFIG_LIMITS.minPredefinedSensorPollSeconds;

  const read = (key: string): Record<string, unknown> => {
    const value = predefinedRaw[key];
    return isRecord(value) ? value : {};
  };
  const common = (key: string) => {
    const entry = read(key);
    return {
      enabled: toBoolean(entry["enabled"], false),
      pollIntervalSeconds: pollSeconds(entry["pollIntervalSeconds"], min),
    };
  };

  const meeting = read("meeting_presence");
  const screen = read("computer_screen");
  const webcam = read("computer_webcam");
  const deviceId = (value: unknown): string => sanitizeText(value, CONFIG_LIMITS.maxDisplayNameLength) || "default";

  const predefined: SensorsConfig["predefined"] = {
    meeting_presence: {
      ...defaults.predefined.meeting_presence,
      ...common("meeting_presence"),
      ...(typeof meeting["shareTitle"] === "boolean" ? { shareTitle: meeting["shareTitle"] } : {}),
    },
    cpu_usage_percent: { ...defaults.predefined.cpu_usage_percent, ...common("cpu_usage_percent") },
    gpu_usage_percent: { ...defaults.predefined.gpu_usage_percent, ...common("gpu_usage_percent") },
    ram_usage_percent: { ...defaults.predefined.ram_usage_percent, ...common("ram_usage_percent") },
    disk_free_percent: { ...defaults.predefined.disk_free_percent, ...common("disk_free_percent") },
    computer_screen: {
      ...defaults.predefined.computer_screen,
      ...common("computer_screen"),
      captureEnabled: toBoolean(screen["captureEnabled"], true),
      screenDeviceId: deviceId(screen["screenDeviceId"]),
    },
    computer_webcam: {
      ...defaults.predefined.computer_webcam,
      ...common("computer_webcam"),
      captureEnabled: toBoolean(webcam["captureEnabled"], true),
      webcamDeviceId: deviceId(webcam["webcamDeviceId"]),
      microphoneDeviceId: deviceId(webcam["microphoneDeviceId"]),
    },
  };

  const custom: CustomSensor[] = [];
  const seen = new Set<string>();
  if (Array.isArray(source["custom"])) {
    for (const entry of source["custom"]) {
      if (!isRecord(entry) || custom.length >= CONFIG_LIMITS.maxCustomSensors) {
        continue;
      }
      const id = sanitizeText(entry["id"], CONFIG_LIMITS.maxDisplayNameLength);
      const command = sanitizeText(entry["command"], CONFIG_LIMITS.maxSensorCommandLength);
      if (!id || !command || seen.has(id)) {
        continue;
      }
      seen.add(id);
      const sensorType = pick(CUSTOM_SENSOR_TYPES, entry["sensorType"], "binary");
      const minPoll =
        sensorType === "doorbell" ? CONFIG_LIMITS.minDoorbellPollSeconds : CONFIG_LIMITS.minCustomSensorPollSeconds;
      custom.push({
        id,
        name: sanitizeText(entry["name"], CONFIG_LIMITS.maxDisplayNameLength) || id,
        sensorType,
        command,
        pollIntervalSeconds: pollSeconds(entry["pollIntervalSeconds"], minPoll),
        enabled: toBoolean(entry["enabled"], false),
      });
    }
  }
  return { predefined, custom };
}

function normalizeDoorbell(raw: unknown): DoorbellConfig {
  const source = isRecord(raw) ? raw : {};
  const action = normalizeAction(source["actionType"], source["payload"], "nothing", false);
  return { enabled: toBoolean(source["enabled"], false), ...action };
}

function normalizeCloudDevices(raw: unknown): CloudDevice[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const devices: CloudDevice[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const parsed = CloudDeviceSchema.safeParse(entry);
    if (parsed.success && !seen.has(parsed.data.id) && devices.length < CONFIG_LIMITS.maxCloudDevices) {
      seen.add(parsed.data.id);
      devices.push(parsed.data);
    }
  }
  return devices;
}

/** Sanitizes any value into a valid DesktopConfig. Never throws. */
export function normalizeDesktopConfig(input: unknown, options: { now?: Date } = {}): DesktopConfig {
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const source = isRecord(input) ? input : {};
  const defaults = buildDefaultConfig(now, undefined, Math.random);

  const record = (key: string): Record<string, unknown> => {
    const value = source[key];
    return isRecord(value) ? value : {};
  };

  const ecosystemRaw = record("ecosystem");
  const authRaw = record("auth");
  const compatibilityRaw = record("compatibility");
  const settingsRaw = record("daemonSettings");

  const deviceLabel = sanitizeText(source["deviceLabel"], CONFIG_LIMITS.maxDisplayNameLength) || defaults.deviceLabel;

  const subscriptionPlan = pick<SubscriptionPlan>(SUBSCRIPTION_PLANS, source["subscriptionPlan"], "unknown");
  const trialParsed = SubscriptionTrialSchema.safeParse(source["subscriptionTrial"]);
  const subscription = {
    subscriptionActive: toBoolean(source["subscriptionActive"], false),
    subscriptionPlan,
    subscriptionEffectivePlan: pick<SubscriptionPlan>(
      SUBSCRIPTION_PLANS,
      source["subscriptionEffectivePlan"],
      subscriptionPlan,
    ),
    subscriptionExpiresAt: normalizeIsoDate(source["subscriptionExpiresAt"]),
  };

  const appLockSalt = sanitizeText(settingsRaw["appLockSalt"], 256);
  const appLockHash = sanitizeText(settingsRaw["appLockHash"], 256);
  const appLockEnabled = toBoolean(settingsRaw["appLockEnabled"], false) && appLockSalt !== "" && appLockHash !== "";
  const language = pick(SUPPORTED_LOCALES, settingsRaw["language"], "en");

  const shortcutsApps = normalizeShortcuts(source["shortcutsApps"], defaults.shortcutsApps);
  const maxCustomSources = resolveMaxCustomSources(subscription, nowMs);
  const preview = buildSourcesPreview(shortcutsApps, maxCustomSources);
  const requestedSource = normalizePositiveInteger(source["activeSourceId"]);
  const activeSourceId =
    requestedSource !== null && preview.some((entry) => entry.sourceId === requestedSource)
      ? requestedSource
      : SOURCE_LIMITS.defaultSourceId;

  const recommended = Array.isArray(compatibilityRaw["powerOnRecommendedEcosystems"])
    ? compatibilityRaw["powerOnRecommendedEcosystems"]
        .map((item) => sanitizeText(item, 40))
        .filter((item) => item !== "")
        .slice(0, 8)
    : defaults.compatibility.powerOnRecommendedEcosystems;

  return {
    schemaVersion: 1,
    cloudDeviceId: sanitizeText(source["cloudDeviceId"], 120) || defaults.cloudDeviceId,
    cloudDevices: normalizeCloudDevices(source["cloudDevices"]),
    deviceLabel,
    homeKitDeviceName: sanitizeText(source["homeKitDeviceName"], CONFIG_LIMITS.maxDisplayNameLength) || deviceLabel,
    macAddresses: normalizeMacAddressList(source["macAddresses"], CONFIG_LIMITS.maxMacAddresses),
    macAddressesInitialized: toBoolean(source["macAddressesInitialized"], false),
    ecosystem: {
      appleHome: toBoolean(ecosystemRaw["appleHome"], defaults.ecosystem.appleHome),
      homeAssistant: toBoolean(ecosystemRaw["homeAssistant"], false),
      mobileApp: toBoolean(ecosystemRaw["mobileApp"], false),
      alexa: toBoolean(ecosystemRaw["alexa"], false),
      matter: toBoolean(ecosystemRaw["matter"], false),
    },
    matter: { mode: pick(MATTER_MODES, record("matter")["mode"], "remote") },
    alexa: { displayCategory: pick(ALEXA_DISPLAY_CATEGORIES, record("alexa")["displayCategory"], "fan") },
    compatibility: {
      appleHomePowerOnSupported: toBoolean(compatibilityRaw["appleHomePowerOnSupported"], false),
      powerOnRecommendedEcosystems: recommended,
    },
    auth: {
      provider: sanitizeText(authRaw["provider"], 60) || defaults.auth.provider,
      isAuthenticated: toBoolean(authRaw["isAuthenticated"], false),
      userEmail: sanitizeText(authRaw["userEmail"], CONFIG_LIMITS.maxEmailLength),
      sessionExpiresAt: normalizeIsoDate(authRaw["sessionExpiresAt"]) ?? "",
      legalAcceptedAt: normalizeIsoDate(authRaw["legalAcceptedAt"]) ?? "",
      legalAcceptedVersion: sanitizeText(authRaw["legalAcceptedVersion"], 40),
    },
    ...subscription,
    subscriptionStatus: pick<SubscriptionStatus>(SUBSCRIPTION_STATUSES, source["subscriptionStatus"], "unknown"),
    subscriptionTrial: trialParsed.success ? trialParsed.data : null,
    maxCustomSources,
    updateAvailable: toBoolean(source["updateAvailable"], false),
    homeKitIdentity: normalizeHomeKitIdentity(source["homeKitIdentity"], now, Math.random),
    daemonSettings: {
      launchAtStartup: toBoolean(settingsRaw["launchAtStartup"], true),
      startMinimized: toBoolean(settingsRaw["startMinimized"], true),
      closeToTray: toBoolean(settingsRaw["closeToTray"], true),
      checkForUpdatesOnStartup: toBoolean(settingsRaw["checkForUpdatesOnStartup"], true),
      preferBetaUpdates: toBoolean(settingsRaw["preferBetaUpdates"], false),
      firstLaunchCompleted: toBoolean(settingsRaw["firstLaunchCompleted"], false),
      appLockEnabled,
      appLockSalt: appLockEnabled ? appLockSalt : "",
      appLockHash: appLockEnabled ? appLockHash : "",
      language,
    },
    sensors: normalizeSensors(source["sensors"]),
    doorbell: normalizeDoorbell(source["doorbell"]),
    remoteBindings: normalizeRemoteBindings(source["remoteBindings"]),
    shortcutsApps,
    homeKitSourcesPreview: preview,
    activeSourceId,
    updatedAt: normalizeIsoDate(source["updatedAt"]) ?? now.toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* Renderer draft + binding resolution                                 */
/* ------------------------------------------------------------------ */

/**
 * Merges a renderer-supplied draft into the persisted config. Only RENDERER_EDITABLE_CONFIG_KEYS are
 * read; a key whose value fails the draft schema is ignored. Stored shortcuts are never dropped by the
 * plan cap.
 */
export function applyRendererDraft(persisted: DesktopConfig, draft: unknown, nowMs: number = Date.now()): DesktopConfig {
  const now = new Date(nowMs);
  if (!isRecord(draft)) {
    return normalizeDesktopConfig(persisted, { now });
  }
  const merged: Record<string, unknown> = { ...persisted };
  let changed = false;
  for (const key of RENDERER_EDITABLE_CONFIG_KEYS) {
    if (!(key in draft) || draft[key] === undefined) {
      continue;
    }
    const parsed = DesktopConfigDraftSchema.shape[key].safeParse(draft[key]);
    if (!parsed.success) {
      continue;
    }
    if (key === "shortcutsApps" && Array.isArray(parsed.data)) {
      const cap = Math.max(resolveMaxCustomSources(persisted, nowMs), persisted.shortcutsApps.length);
      merged[key] = parsed.data.slice(0, cap);
    } else {
      merged[key] = parsed.data;
    }
    changed = true;
  }
  if (changed) {
    merged["updatedAt"] = now.toISOString();
  }
  return normalizeDesktopConfig(merged, { now });
}

export function resolvePowerActionForConfig(config: DesktopConfig): PowerAction {
  const toggle = config.remoteBindings.find((binding) => binding.keyId === "power_toggle");
  return toggle?.systemPowerAction ?? DEFAULT_POWER_ACTION;
}

/** Finds what a remote key does for the given (or currently active) source. */
export function resolveRemoteBindingAction(
  config: DesktopConfig,
  keyId: string,
  sourceId?: number,
): { actionType: RemoteActionType; payload: string; systemPowerAction?: PowerAction } | null {
  const wanted = keyId.trim().toLowerCase();
  const binding = config.remoteBindings.find((entry) => entry.keyId === wanted);
  if (!binding) {
    return null;
  }
  const effectiveSource = sourceId ?? config.activeSourceId;
  const override = binding.sourceOverrides.find((entry) => entry.sourceId === effectiveSource);
  const actionType = override ? override.actionType : binding.actionType;
  const payload = override ? override.payload : binding.payload;
  if (actionType === "system_default" && binding.keyId === "power_toggle") {
    return { actionType, payload, systemPowerAction: resolvePowerActionForConfig(config) };
  }
  return { actionType, payload };
}
