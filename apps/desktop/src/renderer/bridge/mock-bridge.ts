import {
  DesktopConfigDraftSchema,
  PLAN_LIMITS,
  fail,
  ok,
  okEmpty,
  type ActionResult,
  type AlexaRtcSessionCommand,
  type AlexaRuntimeStatus,
  type AppUpdateState,
  type AuditEntry,
  type CapturePermissionsStatus,
  type CloudDevice,
  type CloudSyncStatus,
  type DaemonEvent,
  type DesktopConfig,
  type DesktopEventPayloads,
  type DesktopEventName,
  type ExecutionResult,
  type HomeAssistantBridgeStatus,
  type IntegrationStatus,
  type KnownPlan,
  type LiveCaptureState,
  type MeetingPresence,
  type RemoteRelayDesktopApi,
  type RuntimeInfo,
  type ServiceConnectionState,
  type SubscriptionStatus,
  type BootstrapSnapshot,
  type DeviceCodeIssued,
} from "@remoterelay/shared";
import {
  applyRendererDraft,
  createDefaultDesktopConfig,
  createDefaultRemoteBindings,
  resolveLicenseState,
} from "@remoterelay/core/policy";

/** Local seed accounts mirroring the mock cloud (test values only). */
const MOCK_ACCOUNTS: Readonly<Record<string, { password: string; plan: KnownPlan; status: SubscriptionStatus }>> = {
  "demo@remoterelay.test": { password: "demo-password", plan: "pro", status: "active" },
  "free@remoterelay.test": { password: "free-password", plan: "free", status: "unknown" },
  "ultimate@remoterelay.test": { password: "ultimate-password", plan: "ultimate", status: "active" },
};

export interface MockDesktopApiOptions {
  config?: DesktopConfig;
  /** Delay before the simulated device-code login completes (ms). Default 800. */
  deviceCodeDelayMs?: number;
  now?: () => Date;
}

/** The mock is a full RemoteRelayDesktopApi plus helpers for tests / dev tooling. */
export interface MockDesktopApi extends RemoteRelayDesktopApi {
  mock: {
    getConfig: () => DesktopConfig;
    emit: <K extends DesktopEventName>(event: K, payload: DesktopEventPayloads[K]) => void;
    /** Recorded `desktop:*` invocations as method names, in call order. */
    calls: string[];
    sentRtcResults: unknown[];
  };
}

type Handler = (payload: never) => void;

export function createMockDesktopApi(options: MockDesktopApiOptions = {}): MockDesktopApi {
  const now = options.now ?? (() => new Date());
  const deviceCodeDelayMs = options.deviceCodeDelayMs ?? 800;
  let config: DesktopConfig = options.config ?? createDefaultDesktopConfig({ now: now() });
  let eventSeq = 0;
  const calls: string[] = [];
  const sentRtcResults: unknown[] = [];
  const handlers = new Map<DesktopEventName, Set<Handler>>();
  const events: DaemonEvent[] = [];
  let audit: AuditEntry[] = [];
  let pendingLogin: { cancel: () => void } | null = null;

  const serviceConnection: ServiceConnectionState = {
    state: "embedded",
    mode: "embedded",
    endpoint: null,
    since: now().toISOString(),
    lastError: null,
  };
  const runtime: RuntimeInfo = {
    appVersion: "0.1.0",
    platform: "win32",
    arch: "x64",
    hostname: "MOCK-PC",
    electronVersion: null,
    nodeVersion: "browser",
    dataDir: "(memory)",
    apiBaseUrl: "http://127.0.0.1:8790",
    serviceMode: "embedded",
    ipcEndpoint: null,
    powerDryRun: true,
  };
  let appUpdate: AppUpdateState = {
    status: "disabled",
    currentVersion: runtime.appVersion,
    availableVersion: null,
    progressPercent: null,
    error: null,
    checkedAt: null,
  };
  let cloudSync: CloudSyncStatus = { state: "idle", lastSyncedAt: null, lastError: null, pendingOutbox: 0 };
  const live: LiveCaptureState = {
    webcam: { active: false, sessionId: null, since: null, captureEnabled: false },
    screen: { active: false, sessionId: null, since: null, captureEnabled: false },
  };
  let permissions: CapturePermissionsStatus = { camera: "not-determined", microphone: "not-determined", screen: "granted" };
  let haStatus: HomeAssistantBridgeStatus = {
    enabled: true,
    listening: true,
    host: "127.0.0.1",
    port: 8793,
    pairingCode: null,
    pairingCodeExpiresAt: null,
    pairedClients: 0,
    lastCommandAt: null,
    lastError: null,
  };
  const stubStatus = (integration: "homekit" | "matter"): IntegrationStatus => ({
    integration,
    state: "stub",
    message: "Stub adapter",
    pairing: null,
    details: {},
  });

  function alexaStatus(): AlexaRuntimeStatus {
    return {
      enabled: config.auth.isAuthenticated,
      provisioned: false,
      accountLinked: null,
      mqttState: "disabled",
      deviceId: config.cloudDeviceId,
      thingName: null,
      endpoint: null,
      topics: null,
      lastConnectedAt: null,
      lastError: null,
      lastProvisionedAt: null,
      commandsHandled: 0,
      lastCommand: null,
    };
  }

  function snapshot(): BootstrapSnapshot {
    return {
      config,
      license: resolveLicenseState({ ...config, isAuthenticated: config.auth.isAuthenticated }, now().getTime()),
      runtime,
      serviceConnection,
      appUpdate,
      alexa: alexaStatus(),
      cloudSync,
    };
  }

  function emit<K extends DesktopEventName>(event: K, payload: DesktopEventPayloads[K]): void {
    const set = handlers.get(event);
    if (!set) {
      return;
    }
    for (const handler of [...set]) {
      (handler as (value: DesktopEventPayloads[K]) => void)(payload);
    }
  }

  function subscribe<K extends DesktopEventName>(event: K, handler: (payload: DesktopEventPayloads[K]) => void): () => void {
    let set = handlers.get(event);
    if (!set) {
      set = new Set();
      handlers.set(event, set);
    }
    const stored = handler as Handler;
    set.add(stored);
    return () => {
      set?.delete(stored);
    };
  }

  function pushEvent(type: string, message: string, meta: DaemonEvent["meta"] = {}, level: DaemonEvent["level"] = "info"): void {
    eventSeq += 1;
    const event: DaemonEvent = { id: `mock-evt-${eventSeq}`, timestamp: now().toISOString(), level, type, message, meta };
    events.push(event);
    if (events.length > 200) {
      events.shift();
    }
    emit("daemonEvent", event);
  }

  function pushAudit(action: string, outcome: AuditEntry["outcome"], detail: string): void {
    const entry: AuditEntry = {
      id: `mock-audit-${events.length}-${audit.length}`,
      timestamp: now().toISOString(),
      actor: "desktop",
      action,
      commandId: null,
      outcome,
      detail,
    };
    audit = [...audit, entry].slice(-200);
    emit("auditTrailChanged", audit);
  }

  function setConfig(next: DesktopConfig): void {
    config = { ...next, updatedAt: now().toISOString() };
  }

  function applySignIn(email: string, plan: KnownPlan, status: SubscriptionStatus): void {
    const nowIso = now().toISOString();
    const paid = plan !== "free";
    setConfig({
      ...config,
      auth: {
        ...config.auth,
        provider: "mock-cloud",
        isAuthenticated: true,
        userEmail: email,
        sessionExpiresAt: new Date(now().getTime() + 3_600_000).toISOString(),
      },
      subscriptionPlan: plan,
      subscriptionEffectivePlan: plan,
      subscriptionStatus: status,
      subscriptionActive: paid && status === "active",
      subscriptionExpiresAt: null,
      subscriptionTrial: null,
      maxCustomSources: PLAN_LIMITS[plan].maxCustomSources,
    });
    cloudSync = { state: "ok", lastSyncedAt: nowIso, lastError: null, pendingOutbox: 0 };
    pushEvent("AUTH_SIGNED_IN", `Signed in as ${email}`);
  }

  function dryRunResult(description: string): ExecutionResult {
    return { status: "dry_run", exitCode: null, stdout: description, stderr: "" };
  }

  const configData = (): ActionResult<{ config: DesktopConfig }> => ok({ config });

  const api: MockDesktopApi = {
    /* auth / legal */
    async authSignIn(credentials) {
      calls.push("authSignIn");
      const account = MOCK_ACCOUNTS[credentials.email.toLowerCase()];
      if (!account || account.password !== credentials.password) {
        return fail("INVALID_CREDENTIALS", "Invalid email or password");
      }
      applySignIn(credentials.email.toLowerCase(), account.plan, account.status);
      return configData();
    },
    async authStart() {
      calls.push("authStart");
      const issued: DeviceCodeIssued = {
        userCode: "MOCK-1234",
        verificationUri: `${runtime.apiBaseUrl}/device`,
        verificationUriComplete: `${runtime.apiBaseUrl}/device?user_code=MOCK-1234`,
        expiresAt: new Date(now().getTime() + 600_000).toISOString(),
      };
      pushEvent("AUTH_DEVICE_CODE_ISSUED", "Device code issued", { ...issued });
      return new Promise<ActionResult<{ config: DesktopConfig }>>((resolve) => {
        const timer = setTimeout(() => {
          pendingLogin = null;
          applySignIn("demo@remoterelay.test", "pro", "active");
          resolve(configData());
        }, deviceCodeDelayMs);
        pendingLogin = {
          cancel: () => {
            clearTimeout(timer);
            pendingLogin = null;
            resolve(fail("CANCELLED", "Sign-in cancelled"));
          },
        };
      });
    },
    async authCancel() {
      calls.push("authCancel");
      pendingLogin?.cancel();
      return okEmpty();
    },
    async authSignOut() {
      calls.push("authSignOut");
      const defaults = createDefaultDesktopConfig({ now: now() });
      setConfig({
        ...config,
        auth: defaults.auth,
        subscriptionActive: defaults.subscriptionActive,
        subscriptionPlan: defaults.subscriptionPlan,
        subscriptionEffectivePlan: defaults.subscriptionEffectivePlan,
        subscriptionStatus: defaults.subscriptionStatus,
        subscriptionExpiresAt: null,
        subscriptionTrial: null,
        maxCustomSources: defaults.maxCustomSources,
      });
      cloudSync = { state: "signed_out", lastSyncedAt: null, lastError: null, pendingOutbox: 0 };
      pushEvent("AUTH_SIGNED_OUT", "Signed out");
      return configData();
    },
    async acceptLegalTerms(payload) {
      calls.push("acceptLegalTerms");
      setConfig({
        ...config,
        auth: { ...config.auth, legalAcceptedAt: now().toISOString(), legalAcceptedVersion: payload.version },
      });
      return configData();
    },

    /* config */
    async getBootstrapSnapshot() {
      calls.push("getBootstrapSnapshot");
      return snapshot();
    },
    async getConfig() {
      calls.push("getConfig");
      return config;
    },
    async saveConfig(draft) {
      calls.push("saveConfig");
      const parsed = DesktopConfigDraftSchema.safeParse(draft);
      if (!parsed.success) {
        return fail("INVALID_ARGUMENT", parsed.error.message);
      }
      setConfig(applyRendererDraft(config, parsed.data, now().getTime()));
      return configData();
    },
    async resetConfigAndPairing() {
      calls.push("resetConfigAndPairing");
      setConfig(createDefaultDesktopConfig({ now: now() }));
      pushAudit("config.reset", "succeeded", "Configuration reset");
      return configData();
    },
    async syncCurrentComputerMacs() {
      calls.push("syncCurrentComputerMacs");
      const macAddresses = ["AA:BB:CC:DD:EE:01"];
      setConfig({ ...config, macAddresses, macAddressesInitialized: true });
      return ok({ config, macAddresses });
    },

    /* cloud */
    async getCloudSyncStatus() {
      calls.push("getCloudSyncStatus");
      return cloudSync;
    },
    async refreshCloudState() {
      calls.push("refreshCloudState");
      cloudSync = config.auth.isAuthenticated
        ? { state: "ok", lastSyncedAt: now().toISOString(), lastError: null, pendingOutbox: 0 }
        : { state: "signed_out", lastSyncedAt: null, lastError: null, pendingOutbox: 0 };
      return ok({ config, sync: cloudSync });
    },
    async upsertCloudDevice(payload) {
      calls.push("upsertCloudDevice");
      const nowIso = now().toISOString();
      const existing = config.cloudDevices.find((device) => device.id === payload.id);
      const maxActive = PLAN_LIMITS[config.subscriptionPlan === "unknown" ? "free" : config.subscriptionPlan].maxActiveDevices;
      const device: CloudDevice = {
        id: payload.id ?? `mock-device-${config.cloudDevices.length + 1}`,
        displayName: payload.displayName,
        platform: payload.platform ?? existing?.platform ?? "windows",
        localIp: existing?.localIp ?? null,
        macAddresses: payload.macAddresses ?? existing?.macAddresses ?? [],
        createdAt: existing?.createdAt ?? nowIso,
        updatedAt: nowIso,
        isActive: payload.isActive ?? existing?.isActive ?? true,
        activationRank: existing?.activationRank ?? config.cloudDevices.length + 1,
        maxActiveDevices: maxActive,
        disabledReason: existing?.disabledReason ?? null,
      };
      const others = config.cloudDevices.filter((candidate) => candidate.id !== device.id);
      setConfig({ ...config, cloudDevices: [...others, device] });
      return configData();
    },
    async deleteCloudDevice(payload) {
      calls.push("deleteCloudDevice");
      setConfig({ ...config, cloudDevices: config.cloudDevices.filter((device) => device.id !== payload.id) });
      return configData();
    },

    /* remote / shortcuts */
    async runShortcutApp(shortcutId) {
      calls.push("runShortcutApp");
      const shortcut = config.shortcutsApps.find((item) => item.id === shortcutId);
      if (!shortcut) {
        return fail("NOT_FOUND", `Unknown shortcut ${shortcutId}`);
      }
      pushAudit("shortcut.run", "succeeded", shortcut.name);
      return ok(dryRunResult(`launch ${shortcut.target}`));
    },
    async triggerRemoteKey(keyId) {
      calls.push("triggerRemoteKey");
      const binding = config.remoteBindings.find((item) => item.keyId === keyId);
      if (!binding) {
        return fail("NOT_FOUND", `Unknown key ${keyId}`);
      }
      pushAudit("remote.key", "succeeded", keyId);
      return ok(dryRunResult(`key ${keyId} -> ${binding.actionType}`));
    },
    async testRemoteBinding(binding) {
      calls.push("testRemoteBinding");
      pushAudit("remote.binding.test", "succeeded", binding.systemPowerAction ?? binding.actionType);
      return ok(dryRunResult(`test ${binding.systemPowerAction ?? binding.actionType} ${binding.payload}`.trim()));
    },
    async resetRemoteBindingsToDefault() {
      calls.push("resetRemoteBindingsToDefault");
      setConfig({ ...config, remoteBindings: createDefaultRemoteBindings() });
      return configData();
    },
    async pickAppTarget() {
      calls.push("pickAppTarget");
      return ok({ path: null });
    },

    /* integrations */
    async getAlexaStatus() {
      calls.push("getAlexaStatus");
      return alexaStatus();
    },
    async getHomeKitStatus() {
      calls.push("getHomeKitStatus");
      return stubStatus("homekit");
    },
    async getMatterStatus() {
      calls.push("getMatterStatus");
      return stubStatus("matter");
    },
    async getHomeAssistantBridgeStatus() {
      calls.push("getHomeAssistantBridgeStatus");
      return haStatus;
    },
    async refreshHomeAssistantPairingCode() {
      calls.push("refreshHomeAssistantPairingCode");
      const code = String(Math.floor(100000 + Math.random() * 900000));
      haStatus = {
        ...haStatus,
        pairingCode: code,
        pairingCodeExpiresAt: new Date(now().getTime() + 300_000).toISOString(),
      };
      return ok(haStatus);
    },
    async resetHomeKitPairingData() {
      calls.push("resetHomeKitPairingData");
      return ok(stubStatus("homekit"));
    },
    async resetMatterPairingData() {
      calls.push("resetMatterPairingData");
      return ok(stubStatus("matter"));
    },
    async getHomeKitScreenOptions() {
      calls.push("getHomeKitScreenOptions");
      return [{ id: "screen:0", label: "Primary screen", kind: "screen", isDefault: true }];
    },

    /* capture */
    async getCapturePermissionsStatus() {
      calls.push("getCapturePermissionsStatus");
      return permissions;
    },
    async requestCapturePermission(payload) {
      calls.push("requestCapturePermission");
      permissions = { ...permissions, [payload.kind]: "granted" };
      return ok(permissions);
    },
    async getServiceCaptureDevices() {
      calls.push("getServiceCaptureDevices");
      return [
        { id: "mock-cam", label: "Mock webcam", kind: "video", isDefault: true },
        { id: "mock-mic", label: "Mock microphone", kind: "audio", isDefault: true },
        { id: "screen:0", label: "Primary screen", kind: "screen", isDefault: true },
      ];
    },
    async getLiveCaptureState() {
      calls.push("getLiveCaptureState");
      return live;
    },
    async checkWindowsWebcamMultiInput() {
      calls.push("checkWindowsWebcamMultiInput");
      return ok({ supported: true, inUseBy: [], details: "Mock check" });
    },
    async openWindowsCameraSettings() {
      calls.push("openWindowsCameraSettings");
      return okEmpty();
    },
    async prepareAlexaRtcScreenCapture(payload) {
      calls.push("prepareAlexaRtcScreenCapture");
      return ok({ sourceId: payload.screenDeviceId ?? "screen:0" });
    },

    /* diagnostics */
    async getRuntimeInfo() {
      calls.push("getRuntimeInfo");
      return runtime;
    },
    async getDaemonEventHistory() {
      calls.push("getDaemonEventHistory");
      return [...events];
    },
    async getAuditTrail() {
      calls.push("getAuditTrail");
      return audit;
    },
    async clearAuditTrail() {
      calls.push("clearAuditTrail");
      audit = [];
      emit("auditTrailChanged", audit);
      return okEmpty();
    },
    async getMeetingPresence(): Promise<MeetingPresence> {
      calls.push("getMeetingPresence");
      return { available: true, inMeeting: false, meetingName: null, source: null, updatedAt: now().toISOString() };
    },
    async openMeetingStore() {
      calls.push("openMeetingStore");
      return okEmpty();
    },

    /* updates */
    async getAppUpdateState() {
      calls.push("getAppUpdateState");
      return appUpdate;
    },
    async checkForAppUpdate() {
      calls.push("checkForAppUpdate");
      if (appUpdate.status !== "disabled") {
        appUpdate = { ...appUpdate, status: "not_available", checkedAt: now().toISOString() };
        emit("appUpdateStateChanged", appUpdate);
      }
      return appUpdate;
    },
    async downloadAppUpdate() {
      calls.push("downloadAppUpdate");
      return appUpdate;
    },
    async installDownloadedAppUpdate() {
      calls.push("installDownloadedAppUpdate");
      return fail("NOT_IMPLEMENTED", "No update downloaded");
    },

    /* links */
    async openSubscriptionManagement() {
      calls.push("openSubscriptionManagement");
      return okEmpty();
    },
    async openPricingPlans() {
      calls.push("openPricingPlans");
      return okEmpty();
    },
    async openMobileAppStore() {
      calls.push("openMobileAppStore");
      return okEmpty();
    },
    async openLegalCenter() {
      calls.push("openLegalCenter");
      return okEmpty();
    },

    /* push events */
    onDaemonEvent: (handler) => subscribe("daemonEvent", handler),
    onServiceConnectionStateChanged: (handler) => subscribe("serviceConnectionStateChanged", handler),
    onAppUpdateStateChanged: (handler) => subscribe("appUpdateStateChanged", handler),
    onAuditTrailChanged: (handler) => subscribe("auditTrailChanged", handler),
    onLiveCaptureStateChanged: (handler) => subscribe("liveCaptureStateChanged", handler),
    onMeetingPresenceChanged: (handler) => subscribe("meetingPresenceChanged", handler),
    onHomeKitTalkbackAudioMessage: (handler) => subscribe("homeKitTalkbackAudioMessage", handler),
    onAlexaRtcSessionCommand: (handler: (payload: AlexaRtcSessionCommand) => void) =>
      subscribe("alexaRtcSessionCommand", handler),

    /* send */
    submitAlexaRtcSessionCommandResult(payload) {
      sentRtcResults.push(payload);
    },
    emitAlexaRtcDiagnosticEvent(payload) {
      pushEvent(payload.type, payload.type, payload.meta);
    },

    mock: {
      getConfig: () => config,
      emit,
      calls,
      sentRtcResults,
    },
  };

  return api;
}
