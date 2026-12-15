import { describe, expect, it } from "vitest";
import type { AlexaRtcSessionCommand, AlexaRtcSessionCommandResult } from "@remoterelay/shared";
import { createMockDesktopApi } from "../bridge/mock-bridge.js";
import { createAlexaRtcBridge, RTC_DIAGNOSTIC_TYPES, RTC_ERROR_CODES } from "./alexa-rtc-bridge.js";
import type { AnswerOptions, MediaRequest, RtcMedia, RtcPeer, RtcPeerFactory } from "./peer-factory.js";

interface FakeState {
  requests: MediaRequest[];
  stoppedMedia: number;
  closedPeers: number;
  offers: string[];
  answerOptions: AnswerOptions[];
  attached: number;
}

function createFakeFactory(overrides: { mediaError?: Error; answerError?: Error } = {}) {
  const state: FakeState = { requests: [], stoppedMedia: 0, closedPeers: 0, offers: [], answerOptions: [], attached: 0 };
  const factory: RtcPeerFactory = {
    async acquireMedia(request) {
      state.requests.push(request);
      if (overrides.mediaError) {
        throw overrides.mediaError;
      }
      const media: RtcMedia = {
        label: request.kind,
        stop: () => {
          state.stoppedMedia += 1;
        },
      };
      return media;
    },
    createPeer(): RtcPeer {
      return {
        async setRemoteOffer(sdp) {
          state.offers.push(sdp);
        },
        addMedia() {
          state.attached += 1;
        },
        async createAnswer(options) {
          state.answerOptions.push(options);
          if (overrides.answerError) {
            throw overrides.answerError;
          }
          return "v=0 fake-answer";
        },
        close() {
          state.closedPeers += 1;
        },
      };
    },
  };
  return { factory, state };
}

function offer(overrides: Partial<AlexaRtcSessionCommand> = {}): AlexaRtcSessionCommand {
  return {
    requestId: "req-1",
    sessionId: "sess-1",
    cameraId: "computer_webcam",
    kind: "offer",
    offer: { format: "SDP", value: "v=0 offer" },
    ...overrides,
  };
}

function results(api: ReturnType<typeof createMockDesktopApi>): AlexaRtcSessionCommandResult[] {
  return api.mock.sentRtcResults as AlexaRtcSessionCommandResult[];
}

describe("alexa rtc bridge", () => {
  it("answers an offer with H264 preference and ICE timeout of 3 s", async () => {
    const api = createMockDesktopApi();
    const { factory, state } = createFakeFactory();
    const bridge = createAlexaRtcBridge({ api, factory });
    await bridge.handleCommand(offer());
    expect(results(api)).toEqual([
      {
        requestId: "req-1",
        sessionId: "sess-1",
        ok: true,
        answer: { format: "SDP", value: "v=0 fake-answer" },
        errorCode: null,
        errorMessage: null,
      },
    ]);
    expect(state.offers).toEqual(["v=0 offer"]);
    expect(state.answerOptions).toEqual([{ preferH264: true, iceTimeoutMs: 3000 }]);
    expect(state.attached).toBe(1);
    expect(state.requests[0]?.kind).toBe("webcam");
    expect(bridge.activeSessionIds()).toEqual(["sess-1"]);
    const types = (await api.getDaemonEventHistory()).map((event) => event.type);
    expect(types).toContain(RTC_DIAGNOSTIC_TYPES.offerReceived);
    expect(types).toContain(RTC_DIAGNOSTIC_TYPES.answerReady);
  });

  it("uses the prepared desktop source for the screen camera", async () => {
    const api = createMockDesktopApi();
    const { factory, state } = createFakeFactory();
    await createAlexaRtcBridge({ api, factory }).handleCommand(offer({ cameraId: "computer_screen" }));
    expect(api.mock.calls).toContain("prepareAlexaRtcScreenCapture");
    expect(state.requests[0]).toMatchObject({ kind: "screen" });
    expect(results(api)[0]?.ok).toBe(true);
  });

  it("submits ok:false when media acquisition fails and releases the session", async () => {
    const api = createMockDesktopApi();
    const { factory, state } = createFakeFactory({ mediaError: new Error("no camera") });
    const bridge = createAlexaRtcBridge({ api, factory });
    await bridge.handleCommand(offer());
    expect(results(api)[0]).toMatchObject({ ok: false, answer: null, errorCode: RTC_ERROR_CODES.mediaUnavailable, errorMessage: "no camera" });
    expect(bridge.activeSessionIds()).toEqual([]);
    expect(state.closedPeers).toBe(0);
  });

  it("submits ok:false and cleans up when answering fails", async () => {
    const api = createMockDesktopApi();
    const { factory, state } = createFakeFactory({ answerError: new Error("boom") });
    const bridge = createAlexaRtcBridge({ api, factory });
    await bridge.handleCommand(offer());
    expect(results(api)[0]).toMatchObject({ ok: false, errorCode: RTC_ERROR_CODES.failed, errorMessage: "boom" });
    expect(state.closedPeers).toBe(1);
    expect(state.stoppedMedia).toBe(1);
    const types = (await api.getDaemonEventHistory()).map((event) => event.type);
    expect(types).toContain(RTC_DIAGNOSTIC_TYPES.failed);
  });

  it("fails an offer without SDP", async () => {
    const api = createMockDesktopApi();
    const { factory } = createFakeFactory();
    await createAlexaRtcBridge({ api, factory }).handleCommand(offer({ offer: null }));
    expect(results(api)[0]).toMatchObject({ ok: false, errorCode: RTC_ERROR_CODES.offerMissing });
  });

  it("stop closes the session", async () => {
    const api = createMockDesktopApi();
    const { factory, state } = createFakeFactory();
    const bridge = createAlexaRtcBridge({ api, factory });
    await bridge.handleCommand(offer());
    await bridge.handleCommand(offer({ requestId: "req-2", kind: "stop", offer: null }));
    expect(bridge.activeSessionIds()).toEqual([]);
    expect(state.closedPeers).toBe(1);
    expect(state.stoppedMedia).toBe(1);
    expect(results(api)[1]).toMatchObject({ requestId: "req-2", ok: true, answer: null });
  });

  it("start() subscribes to bridge events and unsubscribe closes sessions", async () => {
    const api = createMockDesktopApi();
    const { factory, state } = createFakeFactory();
    const bridge = createAlexaRtcBridge({ api, factory });
    const stop = bridge.start();
    api.mock.emit("alexaRtcSessionCommand", offer());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(results(api)).toHaveLength(1);
    stop();
    expect(state.closedPeers).toBe(1);
    api.mock.emit("alexaRtcSessionCommand", offer({ requestId: "req-9" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(results(api)).toHaveLength(1);
  });
});
