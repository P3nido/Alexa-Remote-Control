import os from "node:os";
import path from "node:path";
import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  safeStorage,
  session,
  shell,
  systemPreferences,
  Tray,
} from "electron";
import {
  AuditEntrySchema,
  AuthTokensSchema,
  CONFIG_LIMITS,
  DEFAULTS,
  DESKTOP_EVENT_CHANNELS,
  ENV_VARS,
  type AuditEntry,
  type AuthTokens,
  type CapturePermissionsStatus,
  type DesktopConfig,
  type EnvBag,
  type PermissionState,
  type RuntimeInfo,
} from "@remoterelay/shared";
import {
  BoundedLog,
  CloudApiClient,
  DesktopConfigRepository,
  DryRunInputAdapter,
  EncryptedJsonStore,
  MockCameraAdapter,
  NodeProcessRunner,
  ProcessInputAdapter,
  StaticMeetingPresenceProvider,
  StubRtcSessionHandler,
  createLogger,
  createStubIntegrationAdapter,
  listLocalMacAddresses,
  parseLogLevel,
  resolveDataDir,
  resolvePowerDryRun,
  resolveServiceIpcEndpoint,
} from "@remoterelay/core";
import { createDefaultDesktopConfig, normalizeDesktopConfig } from "@remoterelay/core/policy";
import { createServiceHost } from "@remoterelay/daemon";
import { createDesktopController, createLiveCaptureStore } from "./controller/index.js";
import { forwardDesktopEvents, registerDesktopIpc, type IpcMainLike } from "./ipc-registry.js";
import { isSafeExternalUrl } from "./links.js";
import { createRtcBroker } from "./rtc-broker.js";
import { selectSecretProtector } from "./safe-storage-protector.js";
import { createServiceConnection, requestPowerViaService } from "./service-connection.js";
import { createTrayIconPng } from "./tray-icon.js";
import { createUserAppProxy } from "./user-app-proxy.js";
import { buildMainWindowOptions, decideWindowOpen, isAppUrl } from "./window-security.js";

const env: EnvBag = process.env;
const platform = process.platform;
const logger = createLogger({ scope: "desktop", minLevel: parseLogLevel(env[ENV_VARS.LOG_LEVEL]) });
const apiBaseUrl = env[ENV_VARS.API_BASE_URL]?.trim() || DEFAULTS.apiBaseUrl;
const devServerUrl = env["VITE_DEV_SERVER_URL"]?.trim() || undefined;
const rendererDir = path.join(__dirname, "..", "renderer");
const preloadPath = path.join(__dirname, "..", "preload", "preload.cjs");

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let shutdownStarted = false;
let latestConfig: DesktopConfig | null = null;

const PERMISSION_STATES: readonly string[] = ["granted", "denied", "not-determined", "restricted", "unknown"];

function mediaStatus(kind: "camera" | "microphone" | "screen"): PermissionState {
  try {
    const raw = systemPreferences.getMediaAccessStatus(kind);
    return PERMISSION_STATES.includes(raw) ? (raw as PermissionState) : "unknown";
  } catch {
    return "unknown";
  }
}

function permissionsSnapshot(): CapturePermissionsStatus {
  return { camera: mediaStatus("camera"), microphone: mediaStatus("microphone"), screen: mediaStatus("screen") };
}

function isTrustedSender(event: { senderFrame?: { url: string } | null }): boolean {
  const url = event.senderFrame?.url;
  return url ? isAppUrl(url, { devServerUrl, rendererDir }) : false;
}

function showWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function createWindow(onFirstShow: () => void): BrowserWindow {
  const win = new BrowserWindow(buildMainWindowOptions({ preloadPath }));

  win.once("ready-to-show", () => {
    const settings = latestConfig?.daemonSettings;
    const stayHidden = Boolean(settings?.startMinimized && settings.firstLaunchCompleted);
    if (!stayHidden) {
      win.show();
    }
    onFirstShow();
  });

  win.on("close", (event) => {
    if (!quitting && latestConfig?.daemonSettings.closeToTray) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on("closed", () => {
    mainWindow = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    const decision = decideWindowOpen(url);
    if (decision.openExternally) {
      void shell.openExternal(url);
    }
    return { action: decision.action };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!isAppUrl(url, { devServerUrl, rendererDir })) {
      event.preventDefault();
    }
  });

  if (devServerUrl) {
    void win.loadURL(devServerUrl);
  } else {
    void win.loadFile(path.join(rendererDir, "index.html"));
  }
  return win;
}

function createTray(): Tray {
  const icon = nativeImage.createFromBuffer(createTrayIconPng());
  const instance = new Tray(icon);
  instance.setToolTip("RemoteRelay");
  instance.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open RemoteRelay", click: showWindow },
      { type: "separator" },
      {
        label: "Quit",
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
  instance.on("click", showWindow);
  return instance;
}

function configureSession(): void {
  const defaultSession = session.defaultSession;
  defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    callback(permission === "media" && isAppUrl(details.requestingUrl, { devServerUrl, rendererDir }));
  });
  defaultSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) =>
    permission === "media" && isAppUrl(requestingOrigin, { devServerUrl, rendererDir }),
  );
  defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    // Only the app's own renderer may capture the screen.
    const frameUrl = request.frame?.url ?? "";
    if (!isAppUrl(frameUrl, { devServerUrl, rendererDir })) {
      callback({});
      return;
    }
    desktopCapturer
      .getSources({ types: ["screen"] })
      .then((sources) => {
        const first = sources[0];
        if (first) {
          callback({ video: first });
        } else {
          callback({});
        }
      })
      .catch(() => callback({}));
  });
}

async function bootstrap(): Promise<void> {
  const dataDir = resolveDataDir({ env, platform, role: "user" });
  const runner = new NodeProcessRunner();
  const protector = selectSecretProtector({ safeStorage, env, platform, dataDir, runner });

  const configStore = new DesktopConfigRepository({
    filePath: path.join(dataDir, "desktop-config.json"),
    normalize: (raw) => normalizeDesktopConfig(raw),
    createDefault: () => createDefaultDesktopConfig(),
  });
  const tokenStore = new EncryptedJsonStore<AuthTokens>({
    filePath: path.join(dataDir, "auth-session.json"),
    protector,
    parse: (raw) => AuthTokensSchema.parse(raw),
  });
  const audit = new BoundedLog<AuditEntry>({
    max: CONFIG_LIMITS.maxAuditEntries,
    filePath: path.join(dataDir, "audit-trail.json"),
    parse: (raw) => AuditEntrySchema.array().parse(raw),
  });
  await audit.load();

  latestConfig = await configStore.load();
  configStore.onChange((config) => {
    latestConfig = config;
    if (app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: config.daemonSettings.launchAtStartup });
    }
  });

  const input = platform === "win32" ? new ProcessInputAdapter({ runner, platform }) : new DryRunInputAdapter();
  // Real camera/screen capture happens in the renderer (getUserMedia); the main process only keeps flags.
  const camera = new MockCameraAdapter();
  const meeting = new StaticMeetingPresenceProvider();
  const liveCapture = createLiveCaptureStore();
  const homekit = createStubIntegrationAdapter("homekit", { getConfig: () => latestConfig });
  const matter = createStubIntegrationAdapter("matter", { getConfig: () => latestConfig });

  const rtc = createRtcBroker({
    fallback: new StubRtcSessionHandler(),
    logger: createLogger({ scope: "rtc" }),
    sendCommand: (command) => {
      const win = mainWindow;
      if (!win || win.isDestroyed()) {
        return false;
      }
      win.webContents.send(DESKTOP_EVENT_CHANNELS.alexaRtcSessionCommand, command);
      return true;
    },
  });

  const haPort = Number.parseInt(env[ENV_VARS.HA_BRIDGE_PORT] ?? "", 10);
  const connection = createServiceConnection({
    endpoint: resolveServiceIpcEndpoint(platform, env),
    agentId: `desktop-${os.hostname()}-${process.pid}`,
    appVersion: app.getVersion(),
    embeddedEnabled: env[ENV_VARS.EMBEDDED_SERVICE]?.trim() !== "0",
    logger: createLogger({ scope: "service-connection" }),
    onProxyRequest: (request) => proxy(request),
    createEmbeddedHost: () =>
      createServiceHost({
        dataDir: path.join(dataDir, "service"),
        apiBaseUrl,
        platform,
        env,
        ipcEndpoint: null,
        haBridgePort: Number.isFinite(haPort) ? haPort : DEFAULTS.haBridgePort,
        secretProtector: protector,
        logger: createLogger({ scope: "service" }),
        serviceVersion: app.getVersion(),
      }),
  });

  const proxy = createUserAppProxy({
    loadConfig: () => configStore.load(),
    setActiveSource: async (sourceId) => {
      await configStore.update((current) => ({ ...current, activeSourceId: sourceId }));
    },
    input,
    camera,
    meeting,
    rtc,
    liveCapture,
    power: (action) => requestPowerViaService(connection, action),
    logger: createLogger({ scope: "user-app-proxy" }),
  });

  const controller = createDesktopController({
    configStore,
    tokenStore,
    createCloudClient: ({ baseUrl, getAccessToken }) => new CloudApiClient({ baseUrl, getAccessToken }),
    service: connection,
    input,
    camera,
    meeting,
    homekit,
    matter,
    liveCapture,
    rtc,
    audit,
    permissions: {
      get: async () => permissionsSnapshot(),
      request: async (kind) => {
        if (platform === "darwin" && kind !== "screen") {
          await systemPreferences.askForMediaAccess(kind);
        }
        return permissionsSnapshot();
      },
    },
    screenSources: {
      pickSourceId: async (preferred) => {
        const sources = await desktopCapturer.getSources({ types: ["screen"] });
        const match = preferred ? sources.find((s) => s.id === preferred || s.display_id === preferred) : undefined;
        return (match ?? sources[0])?.id ?? null;
      },
    },
    openExternal: async (url) => {
      if (!isSafeExternalUrl(url)) {
        throw new Error("Only http(s) links can be opened");
      }
      await shell.openExternal(url);
    },
    openCameraSettings: () => shell.openExternal("ms-settings:privacy-webcam"),
    pickFile: async () => {
      const options = {
        properties: ["openFile" as const],
        filters:
          platform === "win32"
            ? [
                { name: "Applications", extensions: ["exe", "lnk", "bat", "cmd"] },
                { name: "All files", extensions: ["*"] },
              ]
            : [{ name: "All files", extensions: ["*"] }],
      };
      const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    listMacAddresses: () => listLocalMacAddresses(),
    getRuntimeInfo: (state): RuntimeInfo => ({
      appVersion: app.getVersion(),
      platform,
      arch: process.arch,
      hostname: os.hostname(),
      electronVersion: process.versions.electron ?? null,
      nodeVersion: process.versions.node,
      dataDir,
      apiBaseUrl,
      serviceMode: state.mode,
      ipcEndpoint: state.mode === "external_service" ? state.endpoint : null,
      powerDryRun: resolvePowerDryRun(env),
    }),
    apiBaseUrl,
    platform,
    hostname: os.hostname(),
    appVersion: app.getVersion(),
    fakeUpdate: env[ENV_VARS.FAKE_UPDATE]?.trim() === "1",
    installUpdate: () => {
      quitting = true;
      app.relaunch();
      app.quit();
    },
    logger: createLogger({ scope: "controller", minLevel: parseLogLevel(env[ENV_VARS.LOG_LEVEL]) }),
  });

  const ipcRegistration = registerDesktopIpc({
    ipcMain: ipcMain as unknown as IpcMainLike,
    controller,
    isTrustedSender,
    logger,
  });
  const stopForwarding = forwardDesktopEvents({
    controller,
    send: (channel, payload) => {
      const win = mainWindow;
      if (win && !win.isDestroyed()) {
        win.webContents.send(channel, payload);
      }
    },
  });

  configureSession();
  mainWindow = createWindow(() => {
    const settings = latestConfig?.daemonSettings;
    if (settings && !settings.firstLaunchCompleted) {
      void configStore.update((current) => ({
        ...current,
        daemonSettings: { ...current.daemonSettings, firstLaunchCompleted: true },
      }));
    }
  });
  tray = createTray();

  await controller.start();

  app.on("before-quit", (event) => {
    quitting = true;
    if (shutdownStarted) {
      return;
    }
    shutdownStarted = true;
    event.preventDefault();
    stopForwarding();
    ipcRegistration.dispose();
    controller
      .stop()
      .catch((error: unknown) => logger.warn("Shutdown error", { message: error instanceof Error ? error.message : "unknown" }))
      .finally(() => app.quit());
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.on("window-all-closed", () => {
    app.quit();
  });
  app.on("activate", showWindow);
  void app
    .whenReady()
    .then(() => {
      if (platform === "win32") {
        app.setAppUserModelId("dev.local.remoterelay.rebuild");
      }
      return bootstrap();
    })
    .catch((error: unknown) => {
      logger.error("Desktop failed to start", { message: error instanceof Error ? error.message : "unknown" });
      app.exit(1);
    });
}
