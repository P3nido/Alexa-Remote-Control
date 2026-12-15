import type {
  AlexaRtcSessionCommand,
  AlexaRtcSessionCommandResult,
  Logger,
  RtcAnswer,
  RtcSessionHandler,
} from "@remoterelay/shared";
import { createId, silentLogger } from "@remoterelay/core";

export const RTC_RENDERER_TIMEOUT_MS = 15_000;

export interface RtcBrokerOptions {
  /** Pushes a command to the renderer. Returns false when no renderer can receive it. */
  sendCommand: (command: AlexaRtcSessionCommand) => boolean;
  /** Used when the renderer is absent, times out or reports a failure. */
  fallback: RtcSessionHandler;
  timeoutMs?: number;
  logger?: Logger;
}

export interface RtcBroker extends RtcSessionHandler {
  /** Feeds `submitAlexaRtcSessionCommandResult` payloads. Returns true when a pending request matched. */
  handleResult(result: AlexaRtcSessionCommandResult): boolean;
  /** Asks the renderer to tear a session down (fire and forget). */
  stopSession(input: { sessionId: string; cameraId: string }): void;
  pendingCount(): number;
}

interface Pending {
  sessionId: string;
  resolve: (answer: RtcAnswer | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Forwards WebRTC offers to the renderer and waits for its answer, falling back to the stub handler. */
export function createRtcBroker(options: RtcBrokerOptions): RtcBroker {
  const logger = options.logger ?? silentLogger;
  const timeoutMs = options.timeoutMs ?? RTC_RENDERER_TIMEOUT_MS;
  const pending = new Map<string, Pending>();

  return {
    async handleOffer(request) {
      const requestId = createId("rtc");
      const command: AlexaRtcSessionCommand = {
        requestId,
        sessionId: request.sessionId,
        cameraId: request.cameraId,
        kind: "offer",
        offer: { format: "SDP", value: request.sdp },
      };
      const answer = await new Promise<RtcAnswer | null>((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(requestId);
          logger.warn("Renderer did not answer the RTC offer in time", { sessionId: request.sessionId });
          resolve(null);
        }, timeoutMs);
        pending.set(requestId, { sessionId: request.sessionId, resolve, timer });
        let delivered = false;
        try {
          delivered = options.sendCommand(command);
        } catch (error) {
          logger.warn("Sending the RTC offer to the renderer failed", {
            message: error instanceof Error ? error.message : "unknown",
          });
        }
        if (!delivered) {
          clearTimeout(timer);
          pending.delete(requestId);
          resolve(null);
        }
      });
      return answer ?? options.fallback.handleOffer(request);
    },

    handleResult(result) {
      const entry = pending.get(result.requestId);
      if (!entry || entry.sessionId !== result.sessionId) {
        return false;
      }
      clearTimeout(entry.timer);
      pending.delete(result.requestId);
      entry.resolve(result.ok && result.answer ? result.answer : null);
      return true;
    },

    stopSession(input) {
      try {
        options.sendCommand({
          requestId: createId("rtc"),
          sessionId: input.sessionId,
          cameraId: input.cameraId,
          kind: "stop",
          offer: null,
        });
      } catch {
        // best effort: the renderer may already be gone
      }
    },

    pendingCount: () => pending.size,
  };
}
