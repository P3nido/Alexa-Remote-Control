import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startMockCloud, type MockCloudHandle } from "@remoterelay/mock-cloud";
import { createServiceHost } from "@remoterelay/daemon";
import {
  AuthTokensSchema,
  DEFAULTS,
  type AuthTokens,
  type AuditEntry,
  type DaemonEvent,
  type DesktopConfig,
  type RuntimeInfo,
} from "@remoterelay/shared";
import {
  BoundedLog,
  CloudApiClient,
  DesktopConfigRepository,
  DryRunInputAdapter,
  EncryptedJsonStore,
  MockCameraAdapter,
  PlaintextTestProtector,
  StaticMeetingPresenceProvider,
  createStubIntegrationAdapter,
  delay,
} from "@remoterelay/core";
import { createDefaultDesktopConfig, normalizeDesktopConfig } from "@remoterelay/core/policy";
import { createDesktopController, createLiveCaptureStore, type DesktopController } from "./index.js";
import { createServiceConnection, type IpcClientLike } from "../service-connection.js";
import { createUserAppProxy } from "../user-app-proxy.js";

const DEMO = { email: DEFAULTS.mockSeedUserEmail, password: DEFAULTS.mockSeedUserPassword };

function unreachableIpcClient(): IpcClientLike {
  return {
    connected: false,
    connect: async () => {
      throw new Error("ECONNREFUSED");
    },
    close: async () => undefined,
    sendCommand: async () => {
      throw new Error("not connected");
    },
    onEvent: () => () => undefined,
    onStateChange: () => () => undefined,
  };
}

interface Harness {
  controller: DesktopController;
  mock: MockCloudHandle;
  input: DryRunInputAdapter;
  openExternal: ReturnType<typeof vi.fn<(url: string) => Promise<void>>>;
  configStore: DesktopConfigRepository;
  tokenFile: string;
  events: DaemonEvent[];
  audit: BoundedLog<AuditEntry>;
  dir: string;
}

let harness: Harness | null = null;

async function createHarness(options: { embedded?: boolean; fakeUpdate?: boolean } = {}): Promise<Harness> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rr-desktop-"));
  const mock = await startMockCloud({ httpPort: 0, mqttPort: 0 });
  const configStore = new DesktopConfigRepository({
    filePath: path.join(dir, "desktop-config.json"),
    normalize: (raw) => normalizeDesktopConfig(raw),
    createDefault: () => createDefaultDesktopConfig({ cloudDeviceId: "current-pc-test0001" }),
  });
  const protector = new PlaintextTestProtector();
  const tokenFile = path.join(dir, "auth-session.json");
  const tokenStore = new EncryptedJsonStore<AuthTokens>({ filePath: tokenFile, protector, parse: (raw) => AuthTokensSchema.parse(raw) });
  const audit = new BoundedLog<AuditEntry>({ max: 100 });
  const input = new DryRunInputAdapter();
  const camera = new MockCameraAdapter();
  const meeting = new StaticMeetingPresenceProvider();
  const liveCapture = createLiveCaptureStore();
  const openExternal = vi.fn<(url: string) => Promise<void>>(async () => undefined);

  const proxy = createUserAppProxy({
    loadConfig: () => configStore.load(),
    setActiveSource: async (sourceId) => {
      await configStore.update((current) => ({ ...current, activeSourceId: sourceId }));
    },
    input,
    camera,
    meeting,
    rtc: { handleOffer: async () => ({ format: "SDP", value: "v=0\r\n" }) },
    liveCapture,
  });

  const embedded = options.embedded ?? true;
  const connection = createServiceConnection({
    endpoint: `\\\\.\\pipe\\remoterelay-test-${path.basename(dir)}`,
    agentId: "desktop-test",
    appVersion: "0.0.0-test",
    onProxyRequest: proxy,
    embeddedEnabled: embedded,
    createIpcClient: () => unreachableIpcClient(),
    createEmbeddedHost: () =>
      createServiceHost({
        dataDir: path.join(dir, "service"),
        apiBaseUrl: mock.httpUrl,
        platform: "linux",
        ipcEndpoint: null,
        haBridgePort: null,
        powerDryRun: true,
        secretProtector: new PlaintextTestProtector(),
        sensorPollSeconds: null,
        hostname: "TEST-PC",
        macAddresses: ["AA:BB:CC:DD:EE:01"],
      }),
  });

  const controller = createDesktopController({
    configStore,
    tokenStore,
    createCloudClient: ({ baseUrl, getAccessToken }) => new CloudApiClient({ baseUrl, getAccessToken }),
    service: connection,
    input,
    camera,
    meeting,
    homekit: createStubIntegrationAdapter("homekit"),
    matter: createStubIntegrationAdapter("matter"),
    liveCapture,
    rtc: { handleResult: () => false },
    audit,
    permissions: {
      get: async () => ({ camera: "granted", microphone: "granted", screen: "granted" }),
      request: async () => ({ camera: "granted", microphone: "granted", screen: "granted" }),
    },
    screenSources: { pickSourceId: async (preferred) => preferred ?? "screen:0:0" },
    openExternal,
    openCameraSettings: async () => undefined,
    pickFile: async () => "C:\\apps\\tool.exe",
    listMacAddresses: () => ["AA:BB:CC:DD:EE:01"],
    getRuntimeInfo: (state): RuntimeInfo => ({
      appVersion: "0.0.0-test",
      platform: "linux",
      arch: "x64",
      hostname: "TEST-PC",
      electronVersion: null,
      nodeVersion: process.versions.node,
      dataDir: dir,
      apiBaseUrl: mock.httpUrl,
      serviceMode: state.mode,
      ipcEndpoint: null,
      powerDryRun: true,
    }),
    apiBaseUrl: mock.httpUrl,
    platform: "linux",
    hostname: "TEST-PC",
    appVersion: "1.2.3",
    ...(options.fakeUpdate ? { fakeUpdate: true } : {}),
    sleep: (ms) => delay(Math.min(ms, 20)),
  });
  const events: DaemonEvent[] = [];
  controller.events.on("daemonEvent", (event) => events.push(event));
  await controller.start();
  harness = { controller, mock, input, openExternal, configStore, tokenFile, events, audit, dir };
  return harness;
}

beforeEach(() => {
  harness = null;
});

afterEach(async () => {
  if (harness) {
    await harness.controller.stop().catch(() => undefined);
    await harness.mock.close();
    await fs.rm(harness.dir, { recursive: true, force: true });
  }
});

describe("desktop controller against the mock cloud and an embedded service host", () => {
  it("starts embedded and reports a signed-out bootstrap snapshot", async () => {
    const { controller } = await createHarness();
    const snapshot = await controller.getBootstrapSnapshot();
    expect(snapshot.serviceConnection).toMatchObject({ state: "embedded", mode: "embedded" });
    expect(snapshot.config.auth.isAuthenticated).toBe(false);
    expect(snapshot.license.paidActive).toBe(false);
    expect(snapshot.cloudSync.state).toBe("signed_out");
    expect(snapshot.appUpdate.status).toBe("disabled");
  });

  it("authSignIn authenticates, syncs the pro license and stores tokens encrypted", async () => {
    const { controller, tokenFile } = await createHarness();
    const result = await controller.authSignIn(DEMO);
    expect(result.ok).toBe(true);
    const snapshot = await controller.getBootstrapSnapshot();
    expect(snapshot.config.auth).toMatchObject({ isAuthenticated: true, userEmail: DEMO.email });
    expect(snapshot.license).toMatchObject({ plan: "pro", paidActive: true, blockedReason: null });
    expect(snapshot.config.cloudDevices.some((device) => device.id === "current-pc-test0001" && device.isActive)).toBe(true);
    expect(snapshot.config.macAddresses).toEqual(["AA:BB:CC:DD:EE:01"]);
    expect(snapshot.cloudSync.state).toBe("ok");
    const stored = await fs.readFile(tokenFile, "utf8");
    expect(stored).toContain('"kind":"plaintext_test"');
    // tokens must never land in the config file
    const configText = await fs.readFile(path.join(harness?.dir ?? "", "desktop-config.json"), "utf8");
    expect(configText).not.toContain("accessToken");
  });

  it("authSignIn rejects wrong credentials without throwing", async () => {
    const { controller } = await createHarness();
    const result = await controller.authSignIn({ email: DEMO.email, password: "wrong-password" });
    expect(result.ok).toBe(false);
    expect((await controller.getConfig()).auth.isAuthenticated).toBe(false);
  });

  it("authStart runs the device-code flow: event, browser open, approval, sync", async () => {
    const { controller, mock, openExternal, events } = await createHarness();
    const approver = new CloudApiClient({ baseUrl: mock.httpUrl });
    const login = await approver.loginWithPassword(DEMO);
    const authed = new CloudApiClient({ baseUrl: mock.httpUrl, getAccessToken: () => login.accessToken });
    controller.events.on("daemonEvent", (event) => {
      if (event.type === "AUTH_DEVICE_CODE_ISSUED") {
        const userCode = String(event.meta["userCode"]);
        void authed.approveDeviceCode(userCode);
      }
    });
    const result = await controller.authStart({});
    expect(result.ok).toBe(true);
    expect(events.some((event) => event.type === "AUTH_DEVICE_CODE_ISSUED" && typeof event.meta["verificationUriComplete"] === "string")).toBe(true);
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal.mock.calls[0]?.[0]).toMatch(/^http:\/\//);
    expect((await controller.getBootstrapSnapshot()).license.paidActive).toBe(true);
  });

  it("authCancel aborts a pending device-code flow with CANCELLED", async () => {
    const { controller } = await createHarness();
    const pending = controller.authStart();
    await delay(60);
    expect(await controller.authCancel()).toMatchObject({ ok: true });
    expect(await pending).toMatchObject({ ok: false, errorCode: "CANCELLED" });
  });

  it("authSignOut clears the session and the subscription", async () => {
    const { controller, tokenFile } = await createHarness();
    await controller.authSignIn(DEMO);
    const result = await controller.authSignOut();
    expect(result.ok).toBe(true);
    const snapshot = await controller.getBootstrapSnapshot();
    expect(snapshot.config.auth.isAuthenticated).toBe(false);
    expect(snapshot.license.paidActive).toBe(false);
    await expect(fs.access(tokenFile)).rejects.toThrow();
  });

  it("saveConfig applies editable keys and ignores everything else", async () => {
    const { controller } = await createHarness();
    await controller.authSignIn(DEMO);
    const before = await controller.getConfig();
    const draft = {
      deviceLabel: "Living room PC",
      cloudDeviceId: "attacker-device",
      subscriptionPlan: "ultimate",
      subscriptionActive: false,
      auth: { ...before.auth, userEmail: "evil@example.test" },
      cloudDevices: [],
    };
    const result = await controller.saveConfig(draft as never);
    expect(result.ok).toBe(true);
    const after = await controller.getConfig();
    expect(after.deviceLabel).toBe("Living room PC");
    expect(after.cloudDeviceId).toBe(before.cloudDeviceId);
    expect(after.subscriptionPlan).toBe(before.subscriptionPlan);
    expect(after.subscriptionActive).toBe(before.subscriptionActive);
    expect(after.auth.userEmail).toBe(DEMO.email);
    expect(after.cloudDevices.length).toBe(before.cloudDevices.length);
  });

  it("upserts and deletes cloud devices", async () => {
    const { controller } = await createHarness();
    await controller.authSignIn(DEMO);
    const created = await controller.upsertCloudDevice({ id: "second-pc", displayName: "Office PC", platform: "windows", macAddresses: ["AA:BB:CC:DD:EE:02"] });
    expect(created.ok).toBe(true);
    let config: DesktopConfig = await controller.getConfig();
    expect(config.cloudDevices.map((device) => device.id)).toContain("second-pc");
    const removed = await controller.deleteCloudDevice({ id: "second-pc" });
    expect(removed.ok).toBe(true);
    config = await controller.getConfig();
    expect(config.cloudDevices.map((device) => device.id)).not.toContain("second-pc");
  });

  it("device calls require a session", async () => {
    const { controller } = await createHarness();
    expect(await controller.upsertCloudDevice({ displayName: "x" })).toMatchObject({ ok: false, errorCode: "NOT_AUTHENTICATED" });
    expect(await controller.refreshCloudState()).toMatchObject({ ok: false, errorCode: "NOT_AUTHENTICATED" });
  });

  it("triggerRemoteKey runs through the dry-run input adapter", async () => {
    const { controller, input } = await createHarness();
    const result = await controller.triggerRemoteKey("play_pause");
    expect(result).toMatchObject({ ok: true, data: { status: "dry_run" } });
    expect(input.calls).toEqual([{ kind: "key", keyId: "play_pause" }]);
    expect(await controller.triggerRemoteKey("no_such_key")).toMatchObject({ ok: false, errorCode: "NOT_FOUND" });
  });

  it("triggerRemoteKey for the power key goes through the service in dry-run mode", async () => {
    const { controller, input } = await createHarness();
    await controller.authSignIn(DEMO);
    const result = await controller.triggerRemoteKey("power_toggle");
    expect(result).toMatchObject({ ok: true });
    expect(input.calls).toHaveLength(0);
    if (result.ok) {
      expect(result.data.status).toBe("dry_run");
    }
  });

  it("dashboard power buttons (testRemoteBinding + systemPowerAction) are plan-gated and dry-run", async () => {
    const { controller, input, events } = await createHarness();
    const power = { actionType: "system_default", payload: "", systemPowerAction: "hibernate" } as const;
    // signed out: the service's remote_shutdown gate rejects it, nothing is simulated or executed
    const blocked = await controller.testRemoteBinding(power);
    expect(blocked.ok && blocked.data.status !== "failed").toBe(false);
    expect(events.some((event) => event.type === "POWER_ACTION_DRY_RUN")).toBe(false);
    await controller.authSignIn(DEMO);
    const result = await controller.testRemoteBinding(power);
    expect(result).toMatchObject({ ok: true, data: { status: "dry_run" } });
    expect(input.calls).toHaveLength(0);
    expect(events.some((event) => event.type === "POWER_ACTION_DRY_RUN" && event.meta["action"] === "hibernate")).toBe(true);
  });

  it("testRemoteBinding launches targets and runShortcutApp validates ids", async () => {
    const { controller, input } = await createHarness();
    const tested = await controller.testRemoteBinding({ actionType: "web_url", payload: "https://example.test/" });
    expect(tested.ok).toBe(true);
    expect(input.calls).toEqual([{ kind: "launch", type: "web_url", target: "https://example.test/" }]);
    expect(await controller.runShortcutApp("missing")).toMatchObject({ ok: false, errorCode: "NOT_FOUND" });
    const config = await controller.getConfig();
    const shortcut = config.shortcutsApps[0];
    if (shortcut) {
      expect((await controller.runShortcutApp(shortcut.id)).ok).toBe(true);
    }
  });

  it("opens external links only on http(s) targets derived from the api base url", async () => {
    const { controller, openExternal, mock } = await createHarness();
    expect(await controller.openPricingPlans()).toMatchObject({ ok: true });
    expect(await controller.openLegalCenter("privacy")).toMatchObject({ ok: true });
    expect(await controller.openMobileAppStore("ios")).toMatchObject({ ok: true });
    expect(await controller.openSubscriptionManagement()).toMatchObject({ ok: true });
    const urls = openExternal.mock.calls.map((call) => call[0]);
    expect(urls[0]).toBe(`${mock.httpUrl}/pricing`);
    expect(urls[1]).toBe(`${mock.httpUrl}/legal#privacy`);
    expect(urls[2]).toBe(`${mock.httpUrl}/apps/ios`);
    expect(urls[3]?.startsWith(mock.httpUrl)).toBe(true);
    expect(urls.every((url) => /^https?:\/\//.test(url))).toBe(true);
  });

  it("records an audit trail and clears it", async () => {
    const { controller, audit } = await createHarness();
    await controller.authSignIn(DEMO);
    await delay(20);
    expect(audit.list().some((entry) => entry.action === "auth.sign_in")).toBe(true);
    expect(await controller.getAuditTrail()).toEqual(audit.list());
    expect(await controller.clearAuditTrail()).toMatchObject({ ok: true });
    expect(await controller.getAuditTrail()).toEqual([]);
  });

  it("serves diagnostics, capture and integration getters", async () => {
    const { controller } = await createHarness();
    expect((await controller.getRuntimeInfo()).serviceMode).toBe("embedded");
    expect((await controller.getHomeKitStatus()).state).toBe("stub");
    expect((await controller.getMatterStatus()).integration).toBe("matter");
    expect((await controller.getServiceCaptureDevices()).length).toBeGreaterThan(0);
    expect((await controller.getHomeKitScreenOptions()).every((device) => device.kind === "screen")).toBe(true);
    expect(await controller.getLiveCaptureState()).toMatchObject({ webcam: { active: false }, screen: { active: false } });
    expect(await controller.prepareAlexaRtcScreenCapture({ sessionId: "s1" })).toEqual({ ok: true, data: { sourceId: "screen:0:0" } });
    expect(await controller.pickAppTarget()).toEqual({ ok: true, data: { path: "C:\\apps\\tool.exe" } });
    expect(await controller.checkWindowsWebcamMultiInput()).toMatchObject({ ok: true, data: { supported: false } });
    expect(await controller.openWindowsCameraSettings()).toMatchObject({ ok: false, errorCode: "UNSUPPORTED_PLATFORM" });
    expect((await controller.getAlexaStatus()).mqttState).toBeDefined();
  });

  it("gates Home Assistant pairing behind a paid plan", async () => {
    const { controller } = await createHarness();
    expect(await controller.refreshHomeAssistantPairingCode({ integrationName: "homeassistant" })).toMatchObject({
      ok: false,
      errorCode: "PLAN_REQUIRED",
    });
  });

  it("simulates updates only when REMOTERELAY_FAKE_UPDATE is on", async () => {
    const { controller } = await createHarness();
    expect((await controller.checkForAppUpdate()).status).toBe("disabled");
    expect(await controller.installDownloadedAppUpdate()).toMatchObject({ ok: false, errorCode: "NOT_IMPLEMENTED" });
    await harness?.controller.stop();
    await harness?.mock.close();
    await fs.rm(harness?.dir ?? "", { recursive: true, force: true });
    harness = null;

    const fake = await createHarness({ fakeUpdate: true });
    expect((await fake.controller.checkForAppUpdate()).availableVersion).toBe("1.2.4");
    expect((await fake.controller.downloadAppUpdate()).status).toBe("downloaded");
    expect(await fake.controller.installDownloadedAppUpdate()).toMatchObject({ ok: true });
  });

  it("falls back to safe defaults when no service is reachable and embedding is off", async () => {
    const { controller } = await createHarness({ embedded: false });
    const snapshot = await controller.getBootstrapSnapshot();
    expect(snapshot.serviceConnection.mode).toBe("unavailable");
    expect(snapshot.alexa.mqttState).toBe("disabled");
    expect((await controller.getHomeAssistantBridgeStatus()).enabled).toBe(false);
    // sign-in still works; only the service hand-off is skipped
    expect((await controller.authSignIn(DEMO)).ok).toBe(true);
  });

  it("validates RTC send payloads and records diagnostics as events", async () => {
    const { controller, events } = await createHarness();
    controller.send.emitAlexaRtcDiagnosticEvent({ type: "ALEXA_CAMERA_RTC_TEST", sessionId: "s1", meta: { step: 1 } });
    controller.send.emitAlexaRtcDiagnosticEvent({ nonsense: true });
    controller.send.submitAlexaRtcSessionCommandResult("garbage");
    expect(events.filter((event) => event.type === "ALEXA_CAMERA_RTC_TEST")).toHaveLength(1);
    expect((await controller.getDaemonEventHistory()).some((event) => event.type === "ALEXA_CAMERA_RTC_TEST")).toBe(true);
  });
});
