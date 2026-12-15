import {
  AlexaRtcDiagnosticEventSchema,
  AlexaRtcSessionCommandResultSchema,
  CONFIG_LIMITS,
  DEFAULTS,
  fail,
  ok,
  okEmpty,
  type ActionResult,
  type AlexaRuntimeStatus,
  type AppUpdateState,
  type AuditEntry,
  type AuthSessionSync,
  type AuthTokens,
  type BootstrapSnapshot,
  type CloudBilling,
  type CloudPlatform,
  type CloudSyncStatus,
  type DaemonEvent,
  type DesktopConfig,
  type DesktopEventName,
  type DesktopEventPayloads,
  type DeviceCodeIssued,
  type ExecutionResult,
  type HomeAssistantBridgeStatus,
  type JsonObject,
  type LicenseState,
  type LogLevel,
  type PowerAction,
  type TokenResponse,
} from "@remoterelay/shared";
import {
  CloudApiError,
  TypedEmitter,
  createId,
  errorMessage,
  isTokenExpiring,
  silentLogger,
  systemClock,
  tokensFromResponse,
  waitForDeviceLogin as coreWaitForDeviceLogin,
  type CloudApiClient,
} from "@remoterelay/core";
import {
  applyRendererDraft,
  createDefaultDesktopConfig,
  createDefaultRemoteBindings,
  findActiveShortcut,
  isFeatureAllowed,
  resolveDeviceActivation,
  resolveLicenseState,
  resolveRemoteBindingAction,
  subscriptionFieldsFromCloud,
} from "@remoterelay/core/policy";
import { runBindingAction, type BindingAction } from "../binding-runner.js";
import { requestPowerViaService } from "../service-connection.js";
import { MEETING_STORE_URLS, externalLinks, isSafeExternalUrl } from "../links.js";
import type { DesktopController, DesktopControllerDeps } from "./types.js";

export type { DesktopController, DesktopControllerDeps } from "./types.js";
export { createLiveCaptureStore, type LiveCaptureStore } from "./live-capture.js";

export function emptyAlexaStatus(): AlexaRuntimeStatus {
  return {
    enabled: false,
    provisioned: false,
    accountLinked: null,
    mqttState: "disabled",
    deviceId: null,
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

export function emptyHaStatus(): HomeAssistantBridgeStatus {
  return {
    enabled: false,
    listening: false,
    host: DEFAULTS.haBridgeHost,
    port: null,
    pairingCode: null,
    pairingCodeExpiresAt: null,
    pairedClients: 0,
    lastCommandAt: null,
    lastError: null,
  };
}

function toCloudPlatform(platform: string): CloudPlatform {
  return platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux";
}

function bumpPatch(version: string): string {
  const parts = version.split(".");
  const patch = Number.parseInt(parts[2] ?? "0", 10);
  return `${parts[0] ?? "0"}.${parts[1] ?? "0"}.${Number.isNaN(patch) ? 1 : patch + 1}`;
}

function toFailure(error: unknown): ActionResult<never> {
  if (error instanceof CloudApiError) {
    return fail(error.errorCode || "HTTP_ERROR", error.message);
  }
  return fail("INTERNAL_ERROR", errorMessage(error));
}

function executionResult(execution: ExecutionResult): ActionResult<ExecutionResult> {
  if (execution.status === "failed" || execution.status === "timeout") {
    return fail("EXECUTION_FAILED", execution.stderr || "Execution failed");
  }
  return ok(execution);
}

/**
 * Pure desktop logic behind the 48 `desktop:*` channels. Every side effect (cloud, service, OS, files)
 * arrives through `deps`, so it runs without Electron. ActionResult methods never throw.
 */
export function createDesktopController(deps: DesktopControllerDeps): DesktopController {
  const clock = deps.clock ?? systemClock;
  const logger = deps.logger ?? silentLogger;
  const waitForLogin = deps.waitForDeviceLogin ?? coreWaitForDeviceLogin;
  const emitter = new TypedEmitter<DesktopEventPayloads>();
  const disposers: Array<() => void> = [];

  let session: AuthTokens | null = null;
  let lastBilling: CloudBilling | null = null;
  let authAbort: AbortController | null = null;
  let eventHistory: DaemonEvent[] = [];
  let cloudSync: CloudSyncStatus = { state: "idle", lastSyncedAt: null, lastError: null, pendingOutbox: 0 };
  let appUpdate: AppUpdateState = {
    status: deps.fakeUpdate ? "idle" : "disabled",
    currentVersion: deps.appVersion,
    availableVersion: null,
    progressPercent: null,
    error: null,
    checkedAt: null,
  };

  const nowIso = (): string => clock.now().toISOString();
  const emit = <K extends DesktopEventName>(name: K, payload: DesktopEventPayloads[K]): void => emitter.emit(name, payload);

  /* ----------------------------- events / audit ----------------------------- */

  const recordEvent = (event: DaemonEvent): void => {
    eventHistory = [...eventHistory, event].slice(-CONFIG_LIMITS.maxEventHistory);
    emit("daemonEvent", event);
  };

  const localEvent = (type: string, level: LogLevel, message: string, meta: JsonObject = {}): void => {
    recordEvent({ id: createId("evt"), timestamp: nowIso(), level, type, message, meta });
  };

  const audit = (
    actor: AuditEntry["actor"],
    action: string,
    outcome: AuditEntry["outcome"],
    detail: string,
    commandId: string | null = null,
  ): void => {
    deps.audit
      .append({ id: createId("aud"), timestamp: nowIso(), actor, action, commandId, outcome, detail: detail.slice(0, 300) })
      .catch((error: unknown) => logger.warn("Audit append failed", { message: errorMessage(error) }));
  };

  const auditFromDaemonEvent = (event: DaemonEvent): void => {
    if (event.type !== "ALEXA_MQTT_COMMAND_RESULT") {
      return;
    }
    const status = typeof event.meta["status"] === "string" ? event.meta["status"] : "FAILED";
    const outcome: AuditEntry["outcome"] =
      status === "SUCCEEDED" ? "succeeded" : status === "REJECTED" ? "rejected" : status === "UNSUPPORTED" ? "unsupported" : "failed";
    const action = typeof event.meta["action"] === "string" ? event.meta["action"] : "alexa.command";
    const commandId = typeof event.meta["commandId"] === "string" ? event.meta["commandId"] : null;
    audit("alexa", action, outcome, event.message, commandId);
  };

  /* ------------------------------- helpers ---------------------------------- */

  const cloud = (): CloudApiClient =>
    deps.createCloudClient({ baseUrl: deps.apiBaseUrl, getAccessToken: () => session?.accessToken ?? null });

  const computeLicense = (config: DesktopConfig): LicenseState => {
    const current = config.cloudDevices.find((device) => device.id === config.cloudDeviceId);
    return resolveLicenseState(
      {
        isAuthenticated: config.auth.isAuthenticated,
        subscriptionActive: config.subscriptionActive,
        subscriptionPlan: config.subscriptionPlan,
        subscriptionEffectivePlan: config.subscriptionEffectivePlan,
        subscriptionStatus: config.subscriptionStatus,
        subscriptionExpiresAt: config.subscriptionExpiresAt,
        subscriptionTrial: config.subscriptionTrial,
        maxCustomSources: config.maxCustomSources,
        deviceDisabledReason: current && !current.isActive ? current.disabledReason : null,
      },
      clock.now().getTime(),
    );
  };

  const safeAlexa = async (): Promise<AlexaRuntimeStatus> => {
    try {
      return await deps.service.getAlexaStatus();
    } catch (error) {
      logger.debug("Alexa status unavailable", { message: errorMessage(error) });
      return emptyAlexaStatus();
    }
  };

  const safeHa = async (): Promise<HomeAssistantBridgeStatus> => {
    try {
      return await deps.service.getHomeAssistantBridgeStatus();
    } catch (error) {
      logger.debug("Home Assistant status unavailable", { message: errorMessage(error) });
      return emptyHaStatus();
    }
  };

  const sessionSync = (config: DesktopConfig): AuthSessionSync => ({
    session: session
      ? {
          apiBaseUrl: deps.apiBaseUrl,
          accessToken: session.accessToken,
          refreshToken: session.refreshToken,
          expiresAt: session.expiresAt,
          userEmail: config.auth.userEmail,
          cloudDeviceId: config.cloudDeviceId,
        }
      : null,
  });

  /** Hands config (and optionally the session) to the service. Failures are logged, never thrown. */
  const pushToService = async (options: { auth: boolean } = { auth: true }): Promise<void> => {
    try {
      const config = await deps.configStore.load();
      await deps.service.applyConfig(config);
      if (options.auth) {
        await deps.service.syncAuth(sessionSync(config));
      }
    } catch (error) {
      logger.warn("Service sync failed", { message: errorMessage(error) });
      localEvent("CLOUD_SYNC_FAILED", "warn", `Service sync failed: ${errorMessage(error)}`);
    }
  };

  const persistSession = async (tokens: AuthTokens | null): Promise<void> => {
    session = tokens;
    if (tokens) {
      await deps.tokenStore.save(tokens);
    } else {
      await deps.tokenStore.clear();
    }
  };

  const refreshSession = async (): Promise<void> => {
    const previous = session;
    if (!previous?.refreshToken) {
      throw new CloudApiError({ message: "Session expired", httpStatus: 401, errorCode: "NOT_AUTHENTICATED" });
    }
    const refreshed = await cloud().refresh(previous.refreshToken);
    const next = tokensFromResponse(refreshed, clock.now());
    await persistSession({ ...next, refreshToken: next.refreshToken || previous.refreshToken });
    await deps.configStore.update((config) => ({
      ...config,
      auth: { ...config.auth, sessionExpiresAt: next.expiresAt },
    }));
    await pushToService();
  };

  /** Runs a cloud call with a fresh token, retrying once after a 401 via refresh. */
  const withCloud = async <T>(fn: (api: CloudApiClient) => Promise<T>): Promise<T> => {
    if (!session) {
      throw new CloudApiError({ message: "Not signed in", httpStatus: null, errorCode: "NOT_AUTHENTICATED" });
    }
    if (isTokenExpiring(session, clock.now().getTime()) && session.refreshToken) {
      await refreshSession();
    }
    try {
      return await fn(cloud());
    } catch (error) {
      if (error instanceof CloudApiError && error.httpStatus === 401 && session?.refreshToken) {
        await refreshSession();
        return fn(cloud());
      }
      throw error;
    }
  };

  const syncCloud = async (): Promise<void> => {
    cloudSync = { ...cloudSync, state: "syncing" };
    try {
      const { license, devices, billing } = await withCloud(async (api) => {
        const [licenseResult, devicesResult, billingResult] = await Promise.all([
          api.getLicense(),
          api.listDevices(),
          api.getBilling().catch((): CloudBilling | null => null),
        ]);
        return { license: licenseResult, devices: devicesResult, billing: billingResult };
      });
      lastBilling = billing;
      const fields = subscriptionFieldsFromCloud(license, clock.now().getTime());
      await deps.configStore.update((config) => ({
        ...config,
        ...fields,
        cloudDevices: resolveDeviceActivation(devices),
      }));
      cloudSync = { state: "ok", lastSyncedAt: nowIso(), lastError: null, pendingOutbox: 0 };
    } catch (error) {
      const offline = error instanceof CloudApiError && error.errorCode === "NETWORK_ERROR";
      cloudSync = { ...cloudSync, state: offline ? "offline" : "error", lastError: errorMessage(error) };
      localEvent("CLOUD_SYNC_FAILED", "warn", `Cloud sync failed: ${errorMessage(error)}`);
      throw error;
    }
  };

  const refreshDevicesOnly = async (): Promise<void> => {
    const devices = await withCloud((api) => api.listDevices());
    await deps.configStore.update((config) => ({ ...config, cloudDevices: resolveDeviceActivation(devices) }));
  };

  const ensureCurrentDevice = async (): Promise<void> => {
    let config = await deps.configStore.load();
    if (!config.macAddressesInitialized) {
      config = await deps.configStore.update((current) => ({
        ...current,
        macAddresses: deps.listMacAddresses(),
        macAddressesInitialized: true,
      }));
    }
    const target = config;
    await withCloud((api) =>
      api.upsertDevice({
        id: target.cloudDeviceId,
        displayName: (target.deviceLabel || deps.hostname).slice(0, 80),
        platform: toCloudPlatform(deps.platform),
        localIp: null,
        macAddresses: target.macAddresses.slice(0, 32),
      }),
    );
  };

  const completeSignIn = async (response: TokenResponse): Promise<ActionResult<{ config: DesktopConfig }>> => {
    const tokens = tokensFromResponse(response, clock.now());
    await persistSession(tokens);
    await deps.configStore.update((config) => ({
      ...config,
      auth: {
        ...config.auth,
        provider: "remoterelay",
        isAuthenticated: true,
        userEmail: response.userEmail,
        sessionExpiresAt: tokens.expiresAt,
      },
    }));
    try {
      const profile = await withCloud((api) => api.getProfile());
      if (profile.legalAcceptedAt) {
        await deps.configStore.update((config) => ({
          ...config,
          auth: {
            ...config.auth,
            legalAcceptedAt: profile.legalAcceptedAt ?? "",
            legalAcceptedVersion: profile.legalAcceptedVersion ?? "",
          },
        }));
      }
    } catch (error) {
      logger.warn("Profile fetch failed", { message: errorMessage(error) });
    }
    try {
      await ensureCurrentDevice();
    } catch (error) {
      logger.warn("Device upsert failed", { message: errorMessage(error) });
    }
    try {
      await syncCloud();
    } catch {
      // already recorded in cloudSync and as a local event
    }
    await pushToService();
    localEvent("AUTH_SIGNED_IN", "info", "Signed in", { userEmail: response.userEmail });
    audit("desktop", "auth.sign_in", "succeeded", "Signed in");
    return ok({ config: await deps.configStore.load() });
  };

  const guard = async <T>(fn: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> => {
    try {
      return await fn();
    } catch (error) {
      logger.warn("Desktop action failed", { message: errorMessage(error) });
      return toFailure(error);
    }
  };

  const powerViaService = (action: PowerAction): Promise<ExecutionResult> =>
    requestPowerViaService(deps.service, action, clock.now());

  const runBinding = async (keyId: string | null, action: BindingAction): Promise<ActionResult<ExecutionResult>> => {
    const config = await deps.configStore.load();
    const execution = await runBindingAction({
      input: deps.input,
      config,
      keyId,
      action,
      nowMs: clock.now().getTime(),
      power: powerViaService,
    });
    audit(
      "desktop",
      keyId ? `remote.key.${keyId}` : "remote.binding.test",
      execution.status === "failed" ? "failed" : "succeeded",
      `${action.actionType}: ${execution.status}`,
    );
    return executionResult(execution);
  };

  const openLink = (url: string, action: string): Promise<ActionResult> =>
    guard(async () => {
      if (!isSafeExternalUrl(url)) {
        return fail("INVALID_ARGUMENT", "Only http(s) links can be opened");
      }
      await deps.openExternal(url);
      audit("desktop", action, "succeeded", url);
      return okEmpty();
    });

  const billingUrl = (): string => {
    const base = externalLinks.billing(deps.apiBaseUrl);
    const managed = lastBilling?.managementUrl;
    return managed && isSafeExternalUrl(managed) && managed.startsWith(deps.apiBaseUrl.replace(/\/+$/, "")) ? managed : base;
  };

  const setUpdate = (next: AppUpdateState): AppUpdateState => {
    appUpdate = next;
    emit("appUpdateStateChanged", { ...appUpdate });
    return { ...appUpdate };
  };

  /* ------------------------------- controller ------------------------------- */

  return {
    events: { on: (name, listener) => emitter.on(name, listener) },

    send: {
      submitAlexaRtcSessionCommandResult: (payload) => {
        const parsed = AlexaRtcSessionCommandResultSchema.safeParse(payload);
        if (!parsed.success) {
          logger.warn("Ignoring malformed RTC result");
          return;
        }
        deps.rtc.handleResult(parsed.data);
      },
      emitAlexaRtcDiagnosticEvent: (payload) => {
        const parsed = AlexaRtcDiagnosticEventSchema.safeParse(payload);
        if (!parsed.success) {
          logger.warn("Ignoring malformed RTC diagnostic");
          return;
        }
        localEvent(parsed.data.type, "info", parsed.data.type, { ...parsed.data.meta, sessionId: parsed.data.sessionId });
      },
    },

    async start() {
      try {
        session = await deps.tokenStore.load();
      } catch (error) {
        logger.warn("Stored session could not be read", { message: errorMessage(error) });
        session = null;
      }
      disposers.push(
        deps.service.onEvent((event) => {
          recordEvent(event);
          auditFromDaemonEvent(event);
        }),
        deps.service.onStateChange((state) => emit("serviceConnectionStateChanged", state)),
        deps.liveCapture.onChange((state) => emit("liveCaptureStateChanged", state)),
        deps.meeting.onChange((presence) => emit("meetingPresenceChanged", presence)),
        deps.audit.onChange((entries) => emit("auditTrailChanged", entries)),
      );
      await deps.service.start();
      const config = await deps.configStore.load();
      const expiresAt = session?.expiresAt ?? "";
      if (session && !config.auth.isAuthenticated) {
        await deps.configStore.update((current) => ({
          ...current,
          auth: { ...current.auth, isAuthenticated: true, sessionExpiresAt: expiresAt },
        }));
      } else if (!session && config.auth.isAuthenticated) {
        await deps.configStore.update((current) => ({ ...current, auth: { ...current.auth, isAuthenticated: false } }));
      }
      await pushToService();
      if (session) {
        void syncCloud()
          .then(() => pushToService({ auth: false }))
          .catch(() => undefined);
      } else {
        cloudSync = { ...cloudSync, state: "signed_out" };
      }
    },

    async stop() {
      authAbort?.abort();
      for (const dispose of disposers.splice(0)) {
        dispose();
      }
      await deps.service.stop();
    },

    getAppUpdateStateSnapshot: () => ({ ...appUpdate }),

    /* ---- auth / legal ---- */

    authSignIn: (credentials) =>
      guard(async () => {
        authAbort?.abort();
        const response = await cloud().loginWithPassword({ email: credentials.email, password: credentials.password });
        return completeSignIn(response);
      }),

    authStart: () =>
      guard(async () => {
        authAbort?.abort();
        const abort = new AbortController();
        authAbort = abort;
        try {
          const api = cloud();
          const start = await api.startDeviceLogin(deps.clientName ?? "RemoteRelay Desktop");
          const issued: DeviceCodeIssued = {
            userCode: start.userCode,
            verificationUri: start.verificationUri,
            verificationUriComplete: start.verificationUriComplete,
            expiresAt: new Date(clock.now().getTime() + start.expiresIn * 1000).toISOString(),
          };
          localEvent("AUTH_DEVICE_CODE_ISSUED", "info", "Device sign-in code issued", { ...issued });
          try {
            await deps.openExternal(start.verificationUriComplete);
          } catch (error) {
            logger.warn("Could not open the verification page", { message: errorMessage(error) });
          }
          const response = await waitForLogin(api, start, {
            signal: abort.signal,
            ...(deps.sleep ? { sleep: deps.sleep } : {}),
          });
          if (abort.signal.aborted) {
            return fail("CANCELLED", "Sign-in cancelled");
          }
          return await completeSignIn(response);
        } catch (error) {
          if (abort.signal.aborted || (error instanceof CloudApiError && error.errorCode === "ABORTED")) {
            return fail("CANCELLED", "Sign-in cancelled");
          }
          throw error;
        } finally {
          if (authAbort === abort) {
            authAbort = null;
          }
        }
      }),

    authCancel: async () => {
      authAbort?.abort();
      authAbort = null;
      return okEmpty();
    },

    authSignOut: () =>
      guard(async () => {
        authAbort?.abort();
        await persistSession(null);
        const defaults = createDefaultDesktopConfig({ now: clock.now() });
        const config = await deps.configStore.update((current) => ({
          ...current,
          subscriptionActive: defaults.subscriptionActive,
          subscriptionPlan: defaults.subscriptionPlan,
          subscriptionEffectivePlan: defaults.subscriptionEffectivePlan,
          subscriptionStatus: defaults.subscriptionStatus,
          subscriptionExpiresAt: defaults.subscriptionExpiresAt,
          subscriptionTrial: defaults.subscriptionTrial,
          maxCustomSources: defaults.maxCustomSources,
          cloudDevices: [],
          auth: { ...current.auth, isAuthenticated: false, userEmail: "", sessionExpiresAt: "" },
        }));
        lastBilling = null;
        cloudSync = { state: "signed_out", lastSyncedAt: null, lastError: null, pendingOutbox: 0 };
        await pushToService();
        localEvent("AUTH_SIGNED_OUT", "info", "Signed out");
        audit("desktop", "auth.sign_out", "succeeded", "Signed out");
        return ok({ config });
      }),

    acceptLegalTerms: (payload) =>
      guard(async () => {
        const profile = await withCloud((api) => api.acceptLegal(payload.version));
        const config = await deps.configStore.update((current) => ({
          ...current,
          auth: {
            ...current.auth,
            legalAcceptedAt: profile.legalAcceptedAt ?? nowIso(),
            legalAcceptedVersion: profile.legalAcceptedVersion ?? payload.version,
          },
        }));
        audit("desktop", "legal.accept", "succeeded", `version ${payload.version}`);
        return ok({ config });
      }),

    /* ---- config ---- */

    async getBootstrapSnapshot(): Promise<BootstrapSnapshot> {
      const config = await deps.configStore.load();
      const connection = deps.service.getState();
      return {
        config,
        license: computeLicense(config),
        runtime: deps.getRuntimeInfo(connection),
        serviceConnection: connection,
        appUpdate: { ...appUpdate },
        alexa: await safeAlexa(),
        cloudSync: { ...cloudSync },
      };
    },

    getConfig: () => deps.configStore.load(),

    saveConfig: (draft) =>
      guard(async () => {
        const config = await deps.configStore.update((current) => applyRendererDraft(current, draft, clock.now().getTime()));
        await pushToService({ auth: false });
        return ok({ config });
      }),

    resetConfigAndPairing: () =>
      guard(async () => {
        const config = await deps.configStore.update((current) => ({
          ...createDefaultDesktopConfig({ now: clock.now(), cloudDeviceId: current.cloudDeviceId }),
          auth: current.auth,
          cloudDevices: current.cloudDevices,
          subscriptionActive: current.subscriptionActive,
          subscriptionPlan: current.subscriptionPlan,
          subscriptionEffectivePlan: current.subscriptionEffectivePlan,
          subscriptionStatus: current.subscriptionStatus,
          subscriptionExpiresAt: current.subscriptionExpiresAt,
          subscriptionTrial: current.subscriptionTrial,
          maxCustomSources: current.maxCustomSources,
        }));
        await Promise.all([deps.homekit.resetPairing(), deps.matter.resetPairing()]);
        await pushToService({ auth: false });
        audit("desktop", "config.reset", "succeeded", "Configuration and pairing data reset");
        return ok({ config });
      }),

    syncCurrentComputerMacs: () =>
      guard(async () => {
        const detected = deps.listMacAddresses();
        await deps.configStore.update((current) => ({
          ...current,
          macAddresses: detected,
          macAddressesInitialized: true,
        }));
        if (session) {
          try {
            await ensureCurrentDevice();
            await refreshDevicesOnly();
          } catch (error) {
            logger.warn("Could not publish MAC addresses", { message: errorMessage(error) });
          }
        }
        const config = await deps.configStore.load();
        return ok({ config, macAddresses: config.macAddresses });
      }),

    /* ---- cloud ---- */

    getCloudSyncStatus: async () => ({ ...cloudSync }),

    refreshCloudState: () =>
      guard(async () => {
        if (!session) {
          return fail("NOT_AUTHENTICATED", "Sign in to sync with the cloud");
        }
        await syncCloud();
        await pushToService({ auth: false });
        return ok({ config: await deps.configStore.load(), sync: { ...cloudSync } });
      }),

    upsertCloudDevice: (payload) =>
      guard(async () => {
        await withCloud((api) =>
          api.upsertDevice({
            ...(payload.id ? { id: payload.id } : {}),
            displayName: payload.displayName,
            platform: payload.platform ?? toCloudPlatform(deps.platform),
            macAddresses: payload.macAddresses ?? [],
            ...(payload.isActive !== undefined ? { isActive: payload.isActive } : {}),
          }),
        );
        await refreshDevicesOnly();
        audit("desktop", "cloud.device.upsert", "succeeded", payload.displayName);
        return ok({ config: await deps.configStore.load() });
      }),

    deleteCloudDevice: (payload) =>
      guard(async () => {
        await withCloud((api) => api.deleteDevice(payload.id));
        await refreshDevicesOnly();
        audit("desktop", "cloud.device.delete", "succeeded", payload.id);
        return ok({ config: await deps.configStore.load() });
      }),

    /* ---- remote / shortcuts ---- */

    runShortcutApp: (shortcutId) =>
      guard(async () => {
        const config = await deps.configStore.load();
        const shortcut = findActiveShortcut(config, shortcutId, clock.now().getTime());
        if (!shortcut) {
          return fail("NOT_FOUND", `Unknown shortcut ${shortcutId}`);
        }
        const execution = await deps.input.launchTarget({ type: shortcut.type, target: shortcut.target });
        audit("desktop", "shortcut.run", execution.status === "failed" ? "failed" : "succeeded", shortcut.name);
        return executionResult(execution);
      }),

    triggerRemoteKey: (keyId) =>
      guard(async () => {
        const config = await deps.configStore.load();
        const action = resolveRemoteBindingAction(config, keyId);
        if (!action) {
          return fail("NOT_FOUND", `No binding for key ${keyId}`);
        }
        return runBinding(keyId.trim().toLowerCase(), action);
      }),

    testRemoteBinding: (binding) =>
      guard(() =>
        runBinding(binding.keyId ?? null, {
          actionType: binding.actionType,
          payload: binding.payload,
          systemPowerAction: binding.systemPowerAction,
        }),
      ),

    resetRemoteBindingsToDefault: () =>
      guard(async () => {
        const config = await deps.configStore.update((current) => ({ ...current, remoteBindings: createDefaultRemoteBindings() }));
        await pushToService({ auth: false });
        return ok({ config });
      }),

    pickAppTarget: () => guard(async () => ok({ path: await deps.pickFile() })),

    /* ---- integrations ---- */

    getAlexaStatus: safeAlexa,
    getHomeKitStatus: () => deps.homekit.status(),
    getMatterStatus: () => deps.matter.status(),
    getHomeAssistantBridgeStatus: safeHa,

    refreshHomeAssistantPairingCode: () =>
      guard(async () => {
        const config = await deps.configStore.load();
        if (!isFeatureAllowed(computeLicense(config), "paid_integrations")) {
          return fail("PLAN_REQUIRED", "Home Assistant pairing needs a paid plan");
        }
        return ok(await deps.service.refreshHomeAssistantPairingCode());
      }),

    resetHomeKitPairingData: () => guard(async () => ok(await deps.homekit.resetPairing())),
    resetMatterPairingData: () => guard(async () => ok(await deps.matter.resetPairing())),

    async getHomeKitScreenOptions() {
      const devices = await deps.camera.listDevices();
      return devices.filter((device) => device.kind === "screen");
    },

    /* ---- capture / camera ---- */

    getCapturePermissionsStatus: () => deps.permissions.get(),
    requestCapturePermission: (payload) => guard(async () => ok(await deps.permissions.request(payload.kind))),
    getServiceCaptureDevices: () => deps.camera.listDevices(),
    getLiveCaptureState: async () => deps.liveCapture.get(),

    checkWindowsWebcamMultiInput: (payload) =>
      guard(async () => {
        if (deps.platform !== "win32") {
          return ok({ supported: false, inUseBy: [], details: "Only available on Windows" });
        }
        if (deps.checkWebcamMultiInput) {
          return ok(await deps.checkWebcamMultiInput(payload?.deviceId));
        }
        return ok({ supported: true, inUseBy: [], details: "No other process was found holding the camera" });
      }),

    openWindowsCameraSettings: () =>
      guard(async () => {
        if (deps.platform !== "win32") {
          return fail("UNSUPPORTED_PLATFORM", "Camera settings are only available on Windows");
        }
        await deps.openCameraSettings();
        return okEmpty();
      }),

    prepareAlexaRtcScreenCapture: (payload) =>
      guard(async () => {
        const sourceId = await deps.screenSources.pickSourceId(payload.screenDeviceId);
        if (!sourceId) {
          return fail("NOT_FOUND", "No screen is available to capture");
        }
        return ok({ sourceId });
      }),

    /* ---- diagnostics ---- */

    getRuntimeInfo: async () => deps.getRuntimeInfo(deps.service.getState()),
    getDaemonEventHistory: async () => [...eventHistory],
    getAuditTrail: async () => deps.audit.list(),

    clearAuditTrail: () =>
      guard(async () => {
        await deps.audit.clear();
        return okEmpty();
      }),

    getMeetingPresence: () => deps.meeting.get(),
    openMeetingStore: (store) => openLink(MEETING_STORE_URLS[store], "meeting.store.open"),

    /* ---- updates ---- */

    getAppUpdateState: async () => ({ ...appUpdate }),

    async checkForAppUpdate() {
      if (!deps.fakeUpdate) {
        return { ...appUpdate };
      }
      return setUpdate({
        ...appUpdate,
        status: "available",
        availableVersion: bumpPatch(deps.appVersion),
        progressPercent: null,
        error: null,
        checkedAt: nowIso(),
      });
    },

    async downloadAppUpdate() {
      if (!deps.fakeUpdate || appUpdate.status !== "available") {
        return { ...appUpdate };
      }
      return setUpdate({ ...appUpdate, status: "downloaded", progressPercent: 100 });
    },

    installDownloadedAppUpdate: () =>
      guard(async () => {
        if (!deps.fakeUpdate) {
          return fail("NOT_IMPLEMENTED", "Updates are disabled in this build");
        }
        if (appUpdate.status !== "downloaded") {
          return fail("NOT_FOUND", "No downloaded update to install");
        }
        deps.installUpdate?.();
        return okEmpty();
      }),

    /* ---- billing / legal / links ---- */

    openSubscriptionManagement: () => openLink(billingUrl(), "link.billing"),
    openPricingPlans: () => openLink(externalLinks.pricing(deps.apiBaseUrl), "link.pricing"),
    openMobileAppStore: (platform) => openLink(externalLinks.mobileApp(deps.apiBaseUrl, platform), "link.mobile"),
    openLegalCenter: (sectionId) => openLink(externalLinks.legal(deps.apiBaseUrl, sectionId), "link.legal"),
  };
}
