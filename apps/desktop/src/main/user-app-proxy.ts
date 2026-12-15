import {
  AppLaunchArgsSchema,
  MediaCaptureSetArgsSchema,
  MediaRtcOfferArgsSchema,
  MediaSnapshotArgsSchema,
  RemoteKeyExecuteArgsSchema,
  SourceSelectionSetArgsSchema,
  type CameraAdapter,
  type Clock,
  type DesktopConfig,
  type ExecutionResult,
  type InputAdapter,
  type JsonObject,
  type Logger,
  type MeetingPresenceProvider,
  type PowerAction,
  type RtcSessionHandler,
  type ServiceCommandRequest,
  type ServiceCommandResult,
  type UserAppProxyHandler,
} from "@remoterelay/shared";
import { errorMessage, silentLogger, systemClock } from "@remoterelay/core";
import {
  buildSourcesPreview,
  findActiveShortcut,
  resolveRemoteBindingAction,
  selectActiveShortcuts,
} from "@remoterelay/core/policy";
import { runBindingAction } from "./binding-runner.js";
import type { LiveCaptureStore } from "./controller/live-capture.js";

export interface UserAppProxyDeps {
  loadConfig: () => Promise<DesktopConfig>;
  setActiveSource: (sourceId: number) => Promise<void>;
  input: InputAdapter;
  camera: CameraAdapter;
  meeting: MeetingPresenceProvider;
  rtc: RtcSessionHandler;
  liveCapture?: LiveCaptureStore;
  power?: (action: PowerAction) => Promise<ExecutionResult>;
  clock?: Clock;
  logger?: Logger;
}

function toJsonObject(value: unknown): JsonObject {
  const parsed: unknown = JSON.parse(JSON.stringify(value));
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as JsonObject) : {};
}

function skeleton(request: ServiceCommandRequest): ServiceCommandResult {
  return {
    commandId: request.commandId,
    commandName: request.commandName,
    ok: true,
    route: "service_proxy_user_app",
    status: "SUCCEEDED",
    errorCode: null,
    errorMessage: null,
    execution: null,
    data: null,
    snapshot: null,
    rtcSession: null,
    powerState: null,
  };
}

function rejected(
  request: ServiceCommandRequest,
  status: "FAILED" | "REJECTED" | "UNSUPPORTED" | "INVALID",
  errorCode: string,
  message: string,
): ServiceCommandResult {
  return { ...skeleton(request), ok: false, status, errorCode, errorMessage: message };
}

function fromExecution(request: ServiceCommandRequest, execution: ExecutionResult): ServiceCommandResult {
  const bad = execution.status === "failed" || execution.status === "timeout";
  return {
    ...skeleton(request),
    ok: !bad,
    status: bad ? "FAILED" : "SUCCEEDED",
    errorCode: bad ? "EXECUTION_FAILED" : null,
    errorMessage: bad ? execution.stderr.slice(0, 256) || "Execution failed" : null,
    execution,
  };
}

/** Implements the USER_APP_PROXY_COMMANDS the desktop session can serve. Never throws. */
export function createUserAppProxy(deps: UserAppProxyDeps): UserAppProxyHandler {
  const clock = deps.clock ?? systemClock;
  const logger = deps.logger ?? silentLogger;

  const handle = async (request: ServiceCommandRequest): Promise<ServiceCommandResult> => {
    const name = request.commandName.trim().toLowerCase();
    switch (name) {
      case "source.catalog.get": {
        const config = await deps.loadConfig();
        const sources = buildSourcesPreview(selectActiveShortcuts(config, clock.now().getTime()), config.maxCustomSources);
        return { ...skeleton(request), data: toJsonObject({ sources, activeSourceId: config.activeSourceId }) };
      }
      case "source.selection.get": {
        const config = await deps.loadConfig();
        return { ...skeleton(request), data: { activeSourceId: config.activeSourceId } };
      }
      case "source.selection.set": {
        const args = SourceSelectionSetArgsSchema.safeParse(request.args);
        if (!args.success) {
          return rejected(request, "INVALID", "INVALID_ARGUMENT", "sourceId must be a positive integer");
        }
        const config = await deps.loadConfig();
        const sources = buildSourcesPreview(selectActiveShortcuts(config, clock.now().getTime()), config.maxCustomSources);
        if (!sources.some((source) => source.sourceId === args.data.sourceId)) {
          return rejected(request, "FAILED", "SOURCE_NOT_FOUND", `Unknown source ${args.data.sourceId}`);
        }
        await deps.setActiveSource(args.data.sourceId);
        return { ...skeleton(request), data: { activeSourceId: args.data.sourceId } };
      }
      case "remote.key.execute": {
        const args = RemoteKeyExecuteArgsSchema.safeParse(request.args);
        if (!args.success) {
          return rejected(request, "INVALID", "INVALID_ARGUMENT", "keyId is required");
        }
        const config = await deps.loadConfig();
        const action = resolveRemoteBindingAction(config, args.data.keyId, args.data.sourceId);
        if (!action) {
          return rejected(request, "FAILED", "NOT_FOUND", `No binding for key ${args.data.keyId}`);
        }
        const execution = await runBindingAction({
          input: deps.input,
          config,
          keyId: args.data.keyId.trim().toLowerCase(),
          action,
          nowMs: clock.now().getTime(),
          ...(deps.power ? { power: deps.power } : {}),
        });
        return fromExecution(request, execution);
      }
      case "ui.app.launch": {
        const args = AppLaunchArgsSchema.safeParse(request.args);
        if (!args.success) {
          return rejected(request, "INVALID", "INVALID_ARGUMENT", "shortcutId or type+target required");
        }
        if ("shortcutId" in args.data) {
          const config = await deps.loadConfig();
          const shortcut = findActiveShortcut(config, args.data.shortcutId, clock.now().getTime());
          if (!shortcut) {
            return rejected(request, "FAILED", "SHORTCUT_NOT_FOUND", `Unknown shortcut ${args.data.shortcutId}`);
          }
          return fromExecution(request, await deps.input.launchTarget({ type: shortcut.type, target: shortcut.target }));
        }
        // Arbitrary {type, target} launches (including terminal commands) are never accepted through the
        // service path, whatever the declared origin: the origin of a proxied request cannot be verified
        // (IPC peers self-declare it, and a squatted pipe could forge it). The local UI launches targets
        // directly in the main process (runShortcutApp / testRemoteBinding), not through this proxy.
        return rejected(request, "REJECTED", "ORIGIN_NOT_ALLOWED", "Only configured shortcuts may be launched through the service");
      }
      case "media.camera.snapshot":
      case "media.screen.snapshot": {
        const args = MediaSnapshotArgsSchema.safeParse(request.args);
        if (!args.success) {
          return rejected(request, "INVALID", "INVALID_ARGUMENT", "cameraId is required");
        }
        return { ...skeleton(request), snapshot: await deps.camera.snapshot(args.data.cameraId) };
      }
      case "media.camera.capture.set":
      case "media.screen.capture.set": {
        const args = MediaCaptureSetArgsSchema.safeParse(request.args);
        if (!args.success) {
          return rejected(request, "INVALID", "INVALID_ARGUMENT", "cameraId and enabled are required");
        }
        await deps.camera.setCaptureEnabled(args.data.cameraId, args.data.enabled);
        deps.liveCapture?.setCaptureEnabled(args.data.cameraId, args.data.enabled);
        return { ...skeleton(request), data: { cameraId: args.data.cameraId, enabled: args.data.enabled } };
      }
      case "media.camera.rtc_session.offer":
      case "media.screen.rtc_session.offer": {
        const args = MediaRtcOfferArgsSchema.safeParse(request.args);
        if (!args.success) {
          return rejected(request, "INVALID", "INVALID_ARGUMENT", "cameraId, sessionId and an SDP offer are required");
        }
        const answer = await deps.rtc.handleOffer({
          sessionId: args.data.sessionId,
          cameraId: args.data.cameraId,
          sdp: args.data.offer.value,
        });
        deps.liveCapture?.setSession(args.data.cameraId, args.data.sessionId);
        return {
          ...skeleton(request),
          rtcSession: { sessionId: args.data.sessionId, generatedAt: clock.now().toISOString(), answer },
        };
      }
      case "meeting.presence.get": {
        return { ...skeleton(request), data: toJsonObject(await deps.meeting.get()) };
      }
      default:
        return rejected(request, "UNSUPPORTED", "NOT_IMPLEMENTED", `${request.commandName} is not implemented by the desktop app`);
    }
  };

  return async (request) => {
    try {
      return await handle(request);
    } catch (error) {
      logger.warn("User-app proxy command failed", { commandName: request.commandName, message: errorMessage(error) });
      return rejected(request, "FAILED", "INTERNAL_ERROR", errorMessage(error).slice(0, 256));
    }
  };
}
