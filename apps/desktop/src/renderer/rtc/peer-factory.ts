import { H264_MIME_TYPE, preferCodec } from "./codecs.js";

/** Opaque captured media (camera/microphone or screen). */
export interface RtcMedia {
  readonly label: string;
  stop(): void;
}

export type MediaRequest =
  | { kind: "webcam"; webcamDeviceId: string | null; microphoneDeviceId: string | null }
  /** sourceId from `prepareAlexaRtcScreenCapture`; null falls back to the display picker. */
  | { kind: "screen"; sourceId: string | null };

export interface AnswerOptions {
  preferH264: boolean;
  /** Maximum time to wait for ICE gathering to complete. */
  iceTimeoutMs: number;
}

export interface RtcPeer {
  setRemoteOffer(sdp: string): Promise<void>;
  addMedia(media: RtcMedia): void;
  /** Creates + applies the local answer and resolves with the final SDP (after ICE gathering). */
  createAnswer(options: AnswerOptions): Promise<string>;
  close(): void;
}

/** Adapter around WebRTC so the bridge can be tested with a fake. */
export interface RtcPeerFactory {
  acquireMedia(request: MediaRequest): Promise<RtcMedia>;
  createPeer(): RtcPeer;
}

const NO_DEVICE_IDS = new Set(["", "default", "none"]);

function exactDevice(deviceId: string | null): MediaTrackConstraints | true {
  if (deviceId === null || NO_DEVICE_IDS.has(deviceId)) {
    return true;
  }
  return { deviceId: { exact: deviceId } };
}

class BrowserMedia implements RtcMedia {
  constructor(
    readonly label: string,
    readonly stream: MediaStream,
  ) {}

  stop(): void {
    for (const track of this.stream.getTracks()) {
      track.stop();
    }
  }
}

function waitForIceComplete(pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
  if (pc.iceGatheringState === "complete") {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", onChange);
      resolve();
    };
    const onChange = () => {
      if (pc.iceGatheringState === "complete") {
        finish();
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    pc.addEventListener("icegatheringstatechange", onChange);
  });
}

class BrowserPeer implements RtcPeer {
  private readonly pc: RTCPeerConnection;

  constructor() {
    this.pc = new RTCPeerConnection();
  }

  async setRemoteOffer(sdp: string): Promise<void> {
    await this.pc.setRemoteDescription({ type: "offer", sdp });
  }

  addMedia(media: RtcMedia): void {
    if (!(media instanceof BrowserMedia)) {
      throw new Error("Unsupported media handle");
    }
    for (const track of media.stream.getTracks()) {
      this.pc.addTrack(track, media.stream);
    }
  }

  async createAnswer(options: AnswerOptions): Promise<string> {
    if (options.preferH264) {
      this.applyH264Preference();
    }
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    await waitForIceComplete(this.pc, options.iceTimeoutMs);
    const sdp = this.pc.localDescription?.sdp ?? answer.sdp;
    if (!sdp) {
      throw new Error("Empty local description");
    }
    return sdp;
  }

  close(): void {
    this.pc.close();
  }

  private applyH264Preference(): void {
    const capabilities = RTCRtpReceiver.getCapabilities("video");
    if (!capabilities) {
      return;
    }
    const ordered = preferCodec(capabilities.codecs, H264_MIME_TYPE);
    for (const transceiver of this.pc.getTransceivers()) {
      if (transceiver.receiver.track.kind === "video" && typeof transceiver.setCodecPreferences === "function") {
        transceiver.setCodecPreferences(ordered);
      }
    }
  }
}

/**
 * Electron's desktop capture is addressed through legacy `chromeMediaSource` constraints,
 * which are not part of the DOM typings.
 */
function desktopCaptureConstraints(sourceId: string): MediaStreamConstraints {
  const video: Record<string, unknown> = {
    mandatory: { chromeMediaSource: "desktop", chromeMediaSourceId: sourceId },
  };
  return { audio: false, video: video as MediaTrackConstraints };
}

export function createBrowserPeerFactory(): RtcPeerFactory {
  return {
    async acquireMedia(request) {
      if (request.kind === "webcam") {
        const wantsAudio = request.microphoneDeviceId !== null && request.microphoneDeviceId !== "none";
        const stream = await navigator.mediaDevices.getUserMedia({
          video: exactDevice(request.webcamDeviceId),
          audio: wantsAudio ? exactDevice(request.microphoneDeviceId) : false,
        });
        return new BrowserMedia("webcam", stream);
      }
      const stream =
        request.sourceId !== null
          ? await navigator.mediaDevices.getUserMedia(desktopCaptureConstraints(request.sourceId))
          : await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      return new BrowserMedia("screen", stream);
    },
    createPeer: () => new BrowserPeer(),
  };
}
