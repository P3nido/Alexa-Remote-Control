import {
  DESKTOP_EVENT_CHANNELS,
  DESKTOP_INVOKE_CHANNELS,
  DESKTOP_INVOKE_PAYLOAD_SCHEMAS,
  DESKTOP_SEND_CHANNELS,
  fail,
  type DesktopEventName,
  type DesktopEventPayloads,
  type DesktopInvokeMethod,
  type DesktopSendName,
  type Logger,
} from "@remoterelay/shared";
import { errorMessage, silentLogger } from "@remoterelay/core";
import type { DesktopController } from "./controller/types.js";

/** The slice of electron's IpcMainInvokeEvent the registry looks at. */
export interface IpcEventLike {
  senderFrame?: { url: string } | null;
}

export type IpcListener = (event: IpcEventLike, ...args: unknown[]) => unknown;

/** The slice of electron's ipcMain used here, so tests can inject a fake. */
export interface IpcMainLike {
  handle(channel: string, listener: IpcListener): void;
  on(channel: string, listener: IpcListener): void;
  removeHandler(channel: string): void;
  removeListener(channel: string, listener: IpcListener): void;
}

/** "action" methods return ActionResult (errors become fail()); "data" methods return plain values (errors reject). */
const RESULT_KIND: Readonly<Record<DesktopInvokeMethod, "action" | "data">> = {
  authSignIn: "action",
  authStart: "action",
  authCancel: "action",
  authSignOut: "action",
  acceptLegalTerms: "action",
  getBootstrapSnapshot: "data",
  getConfig: "data",
  saveConfig: "action",
  resetConfigAndPairing: "action",
  syncCurrentComputerMacs: "action",
  getCloudSyncStatus: "data",
  refreshCloudState: "action",
  upsertCloudDevice: "action",
  deleteCloudDevice: "action",
  runShortcutApp: "action",
  triggerRemoteKey: "action",
  testRemoteBinding: "action",
  resetRemoteBindingsToDefault: "action",
  pickAppTarget: "action",
  getAlexaStatus: "data",
  getHomeKitStatus: "data",
  getMatterStatus: "data",
  getHomeAssistantBridgeStatus: "data",
  refreshHomeAssistantPairingCode: "action",
  resetHomeKitPairingData: "action",
  resetMatterPairingData: "action",
  getHomeKitScreenOptions: "data",
  getCapturePermissionsStatus: "data",
  requestCapturePermission: "action",
  getServiceCaptureDevices: "data",
  getLiveCaptureState: "data",
  checkWindowsWebcamMultiInput: "action",
  openWindowsCameraSettings: "action",
  prepareAlexaRtcScreenCapture: "action",
  getRuntimeInfo: "data",
  getDaemonEventHistory: "data",
  getAuditTrail: "data",
  clearAuditTrail: "action",
  getMeetingPresence: "data",
  openMeetingStore: "action",
  getAppUpdateState: "data",
  checkForAppUpdate: "data",
  downloadAppUpdate: "data",
  installDownloadedAppUpdate: "action",
  openSubscriptionManagement: "action",
  openPricingPlans: "action",
  openMobileAppStore: "action",
  openLegalCenter: "action",
};

export interface RegisterDesktopIpcOptions {
  ipcMain: IpcMainLike;
  controller: DesktopController;
  /** Rejects calls from frames that are not the app's own renderer. */
  isTrustedSender?: (event: IpcEventLike) => boolean;
  logger?: Logger;
}

export interface DesktopIpcRegistration {
  /** invoke handlers registered (48) */
  handlerCount: number;
  dispose(): void;
}

export function registerDesktopIpc(options: RegisterDesktopIpcOptions): DesktopIpcRegistration {
  const { ipcMain, controller } = options;
  const logger = options.logger ?? silentLogger;
  const trusted = options.isTrustedSender ?? (() => true);
  const disposers: Array<() => void> = [];
  let handlerCount = 0;

  for (const method of Object.keys(DESKTOP_INVOKE_CHANNELS) as DesktopInvokeMethod[]) {
    const channel = DESKTOP_INVOKE_CHANNELS[method];
    const kind = RESULT_KIND[method];
    const schema = DESKTOP_INVOKE_PAYLOAD_SCHEMAS[method];
    // The controller's methods are individually typed; the registry dispatches generically after validation.
    const invoke = controller[method] as unknown as (...args: unknown[]) => Promise<unknown>;

    ipcMain.handle(channel, async (event, ...args) => {
      if (!trusted(event)) {
        logger.warn("Rejected IPC call from an untrusted sender", { channel });
        if (kind === "action") {
          return fail("FORBIDDEN", "Untrusted sender");
        }
        throw new Error("FORBIDDEN: untrusted sender");
      }
      let callArgs = args;
      if (schema) {
        const parsed = schema.safeParse(args[0]);
        if (!parsed.success) {
          const message = parsed.error.issues[0]?.message ?? "Invalid payload";
          if (kind === "action") {
            return fail("INVALID_ARGUMENT", message);
          }
          throw new Error(`INVALID_ARGUMENT: ${message}`);
        }
        callArgs = [parsed.data as unknown, ...args.slice(1)];
      }
      try {
        return await invoke.apply(controller, callArgs);
      } catch (error) {
        logger.error("IPC handler threw", { channel, message: errorMessage(error) });
        if (kind === "action") {
          return fail("INTERNAL_ERROR", errorMessage(error));
        }
        throw error;
      }
    });
    disposers.push(() => ipcMain.removeHandler(channel));
    handlerCount += 1;
  }

  for (const name of Object.keys(DESKTOP_SEND_CHANNELS) as DesktopSendName[]) {
    const channel = DESKTOP_SEND_CHANNELS[name];
    const listener: IpcListener = (event, ...args) => {
      if (!trusted(event)) {
        return;
      }
      try {
        controller.send[name](args[0]);
      } catch (error) {
        logger.error("IPC send handler threw", { channel, message: errorMessage(error) });
      }
    };
    ipcMain.on(channel, listener);
    disposers.push(() => ipcMain.removeListener(channel, listener));
  }

  return {
    handlerCount,
    dispose() {
      for (const dispose of disposers.splice(0)) {
        dispose();
      }
    },
  };
}

/** Pushes every controller event to the renderer through `send(channel, payload)`. */
export function forwardDesktopEvents(options: {
  controller: DesktopController;
  send: (channel: string, payload: unknown) => void;
}): () => void {
  const disposers = (Object.keys(DESKTOP_EVENT_CHANNELS) as DesktopEventName[]).map((name) =>
    options.controller.events.on(name, (payload: DesktopEventPayloads[typeof name]) =>
      options.send(DESKTOP_EVENT_CHANNELS[name], payload),
    ),
  );
  return () => {
    for (const dispose of disposers) {
      dispose();
    }
  };
}
