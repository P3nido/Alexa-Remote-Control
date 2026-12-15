import { SCREEN_CAMERA_IDS, type Clock, type LiveCaptureState } from "@remoterelay/shared";
import { TypedEmitter, systemClock } from "@remoterelay/core";

export interface LiveCaptureStore {
  get(): LiveCaptureState;
  setCaptureEnabled(cameraId: string, enabled: boolean): void;
  /** sessionId null = the live session ended */
  setSession(cameraId: string, sessionId: string | null): void;
  onChange(listener: (state: LiveCaptureState) => void): () => void;
}

function channelOf(cameraId: string): "screen" | "webcam" {
  return (SCREEN_CAMERA_IDS as readonly string[]).includes(cameraId) ? "screen" : "webcam";
}

export function createLiveCaptureStore(options: { clock?: Clock } = {}): LiveCaptureStore {
  const clock = options.clock ?? systemClock;
  const emitter = new TypedEmitter<{ change: LiveCaptureState }>();
  const empty = () => ({ active: false, sessionId: null, since: null, captureEnabled: false });
  let state: LiveCaptureState = { webcam: empty(), screen: empty() };

  const snapshot = (): LiveCaptureState => ({ webcam: { ...state.webcam }, screen: { ...state.screen } });
  const publish = (): void => emitter.emit("change", snapshot());

  return {
    get: snapshot,
    setCaptureEnabled(cameraId, enabled) {
      const channel = channelOf(cameraId);
      state = { ...state, [channel]: { ...state[channel], captureEnabled: enabled } };
      publish();
    },
    setSession(cameraId, sessionId) {
      const channel = channelOf(cameraId);
      const previous = state[channel];
      state = {
        ...state,
        [channel]: {
          ...previous,
          active: sessionId !== null,
          sessionId,
          since: sessionId === null ? null : clock.now().toISOString(),
        },
      };
      publish();
    },
    onChange: (listener) => emitter.on("change", listener),
  };
}
