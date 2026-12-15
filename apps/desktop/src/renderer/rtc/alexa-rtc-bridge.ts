import { SCREEN_CAMERA_IDS } from "@remoterelay/shared";
import type {
  AlexaRtcSessionCommand,
  AlexaRtcSessionCommandResult,
  JsonObject,
  RemoteRelayDesktopApi,
} from "@remoterelay/shared";
import type { MediaRequest, RtcMedia, RtcPeer, RtcPeerFactory } from "./peer-factory.js";

export type RtcBridgeApi = Pick<
  RemoteRelayDesktopApi,
  | "getConfig"
  | "prepareAlexaRtcScreenCapture"
  | "submitAlexaRtcSessionCommandResult"
  | "emitAlexaRtcDiagnosticEvent"
  | "onAlexaRtcSessionCommand"
>;

export interface AlexaRtcBridgeOptions {
  api: RtcBridgeApi;
  factory: RtcPeerFactory;
  /** Max wait for ICE gathering (default 3000 ms). */
  iceTimeoutMs?: number;
}

export interface AlexaRtcBridge {
  /** Subscribes to main's session commands; returns the unsubscribe function (also closes sessions). */
  start(): () => void;
  handleCommand(command: AlexaRtcSessionCommand): Promise<void>;
  closeAll(): void;
  activeSessionIds(): string[];
}

export const RTC_ERROR_CODES = {
  offerMissing: "RTC_OFFER_MISSING",
  mediaUnavailable: "RTC_MEDIA_UNAVAILABLE",
  cancelled: "RTC_SESSION_CANCELLED",
  failed: "RTC_SESSION_FAILED",
} as const;

export const RTC_DIAGNOSTIC_TYPES = {
  offerReceived: "ALEXA_CAMERA_RTC_OFFER_RECEIVED",
  mediaAcquired: "ALEXA_CAMERA_RTC_MEDIA_ACQUIRED",
  answerReady: "ALEXA_CAMERA_RTC_ANSWER_READY",
  failed: "ALEXA_CAMERA_RTC_FAILED",
  stopped: "ALEXA_CAMERA_RTC_STOPPED",
} as const;

export const DEFAULT_ICE_TIMEOUT_MS = 3000;

class RtcBridgeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "RtcBridgeError";
  }
}

interface SessionEntry {
  readonly sessionId: string;
  cancelled: boolean;
  peer: RtcPeer | null;
  media: RtcMedia | null;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isScreenCamera(cameraId: string): boolean {
  return (SCREEN_CAMERA_IDS as readonly string[]).includes(cameraId);
}

export function createAlexaRtcBridge(options: AlexaRtcBridgeOptions): AlexaRtcBridge {
  const { api, factory } = options;
  const iceTimeoutMs = options.iceTimeoutMs ?? DEFAULT_ICE_TIMEOUT_MS;
  const sessions = new Map<string, SessionEntry>();

  const diagnostic = (type: string, sessionId: string | null, meta: JsonObject) => {
    api.emitAlexaRtcDiagnosticEvent({ type, sessionId, meta });
  };

  const release = (entry: SessionEntry) => {
    entry.cancelled = true;
    entry.peer?.close();
    entry.media?.stop();
    entry.peer = null;
    entry.media = null;
    if (sessions.get(entry.sessionId) === entry) {
      sessions.delete(entry.sessionId);
    }
  };

  const submit = (result: AlexaRtcSessionCommandResult) => {
    api.submitAlexaRtcSessionCommandResult(result);
  };

  const buildMediaRequest = async (command: AlexaRtcSessionCommand): Promise<MediaRequest> => {
    const config = await api.getConfig();
    const predefined = config.sensors.predefined;
    if (isScreenCamera(command.cameraId)) {
      const prepared = await api.prepareAlexaRtcScreenCapture({
        sessionId: command.sessionId,
        screenDeviceId: predefined.computer_screen.screenDeviceId,
      });
      return { kind: "screen", sourceId: prepared.ok ? prepared.data.sourceId : null };
    }
    return {
      kind: "webcam",
      webcamDeviceId: predefined.computer_webcam.webcamDeviceId,
      microphoneDeviceId: predefined.computer_webcam.microphoneDeviceId,
    };
  };

  const handleOffer = async (command: AlexaRtcSessionCommand): Promise<void> => {
    const previous = sessions.get(command.sessionId);
    if (previous) {
      release(previous);
    }
    const entry: SessionEntry = { sessionId: command.sessionId, cancelled: false, peer: null, media: null };
    sessions.set(command.sessionId, entry);
    const meta: JsonObject = { cameraId: command.cameraId, requestId: command.requestId };
    diagnostic(RTC_DIAGNOSTIC_TYPES.offerReceived, command.sessionId, meta);

    const ensureLive = () => {
      if (entry.cancelled) {
        throw new RtcBridgeError(RTC_ERROR_CODES.cancelled, "Session was stopped before the answer was ready");
      }
    };

    try {
      if (!command.offer) {
        throw new RtcBridgeError(RTC_ERROR_CODES.offerMissing, "Offer command carried no SDP");
      }
      const request = await buildMediaRequest(command);
      ensureLive();
      try {
        entry.media = await factory.acquireMedia(request);
      } catch (error) {
        throw new RtcBridgeError(RTC_ERROR_CODES.mediaUnavailable, describeError(error));
      }
      if (entry.cancelled) {
        entry.media.stop();
        entry.media = null;
        ensureLive();
      }
      diagnostic(RTC_DIAGNOSTIC_TYPES.mediaAcquired, command.sessionId, { ...meta, kind: request.kind });

      const peer = factory.createPeer();
      entry.peer = peer;
      await peer.setRemoteOffer(command.offer.value);
      ensureLive();
      if (entry.media) {
        peer.addMedia(entry.media);
      }
      const answer = await peer.createAnswer({ preferH264: true, iceTimeoutMs });
      ensureLive();
      submit({
        requestId: command.requestId,
        sessionId: command.sessionId,
        ok: true,
        answer: { format: "SDP", value: answer },
        errorCode: null,
        errorMessage: null,
      });
      diagnostic(RTC_DIAGNOSTIC_TYPES.answerReady, command.sessionId, { ...meta, answerLength: answer.length });
    } catch (error) {
      const code = error instanceof RtcBridgeError ? error.code : RTC_ERROR_CODES.failed;
      const message = describeError(error);
      release(entry);
      submit({
        requestId: command.requestId,
        sessionId: command.sessionId,
        ok: false,
        answer: null,
        errorCode: code,
        errorMessage: message,
      });
      diagnostic(RTC_DIAGNOSTIC_TYPES.failed, command.sessionId, { ...meta, errorCode: code, errorMessage: message });
    }
  };

  const handleStop = (command: AlexaRtcSessionCommand): void => {
    const entry = sessions.get(command.sessionId);
    if (entry) {
      release(entry);
    }
    diagnostic(RTC_DIAGNOSTIC_TYPES.stopped, command.sessionId, {
      cameraId: command.cameraId,
      hadSession: entry !== undefined,
    });
    submit({
      requestId: command.requestId,
      sessionId: command.sessionId,
      ok: true,
      answer: null,
      errorCode: null,
      errorMessage: null,
    });
  };

  const bridge: AlexaRtcBridge = {
    async handleCommand(command) {
      if (command.kind === "offer") {
        await handleOffer(command);
      } else {
        handleStop(command);
      }
    },
    closeAll() {
      for (const entry of [...sessions.values()]) {
        release(entry);
      }
    },
    activeSessionIds: () => [...sessions.keys()],
    start() {
      const unsubscribe = api.onAlexaRtcSessionCommand((command) => {
        void bridge.handleCommand(command);
      });
      return () => {
        unsubscribe();
        bridge.closeAll();
      };
    },
  };
  return bridge;
}
