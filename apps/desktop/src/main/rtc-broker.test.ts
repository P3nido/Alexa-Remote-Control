import { afterEach, describe, expect, it, vi } from "vitest";
import { StubRtcSessionHandler } from "@remoterelay/core";
import type { AlexaRtcSessionCommand } from "@remoterelay/shared";
import { createRtcBroker } from "./rtc-broker.js";

const request = { sessionId: "sess-1", cameraId: "computer_webcam", sdp: "v=0\r\n" };
const answer = { format: "SDP" as const, value: "v=0\r\na=answer\r\n" };

afterEach(() => {
  vi.useRealTimers();
});

describe("createRtcBroker", () => {
  it("forwards the offer to the renderer and resolves with its answer", async () => {
    const sent: AlexaRtcSessionCommand[] = [];
    const broker = createRtcBroker({
      fallback: new StubRtcSessionHandler(),
      sendCommand: (command) => {
        sent.push(command);
        return true;
      },
    });
    const pending = broker.handleOffer(request);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "offer", sessionId: "sess-1", cameraId: "computer_webcam", offer: { format: "SDP", value: "v=0\r\n" } });
    expect(broker.pendingCount()).toBe(1);
    expect(
      broker.handleResult({ requestId: sent[0]?.requestId ?? "", sessionId: "sess-1", ok: true, answer, errorCode: null, errorMessage: null }),
    ).toBe(true);
    await expect(pending).resolves.toEqual(answer);
    expect(broker.pendingCount()).toBe(0);
  });

  it("falls back to the stub when the renderer is unavailable", async () => {
    const broker = createRtcBroker({ fallback: new StubRtcSessionHandler(), sendCommand: () => false });
    const result = await broker.handleOffer(request);
    expect(result.value).toContain("a=x-remoterelay-stub");
  });

  it("falls back to the stub after 15 s without an answer", async () => {
    vi.useFakeTimers();
    const broker = createRtcBroker({ fallback: new StubRtcSessionHandler(), sendCommand: () => true });
    const pending = broker.handleOffer(request);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(broker.pendingCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(2);
    expect((await pending).value).toContain("a=x-remoterelay-stub");
    expect(broker.pendingCount()).toBe(0);
  });

  it("falls back when the renderer reports a failure, and ignores unknown results", async () => {
    let requestId = "";
    const broker = createRtcBroker({
      fallback: new StubRtcSessionHandler(),
      sendCommand: (command) => {
        requestId = command.requestId;
        return true;
      },
    });
    const pending = broker.handleOffer(request);
    expect(broker.handleResult({ requestId: "other", sessionId: "sess-1", ok: true, answer, errorCode: null, errorMessage: null })).toBe(false);
    expect(broker.handleResult({ requestId, sessionId: "wrong-session", ok: true, answer, errorCode: null, errorMessage: null })).toBe(false);
    broker.handleResult({ requestId, sessionId: "sess-1", ok: false, answer: null, errorCode: "NO_MEDIA", errorMessage: "no camera" });
    expect((await pending).value).toContain("a=x-remoterelay-stub");
  });

  it("sends a stop command without waiting", () => {
    const sent: AlexaRtcSessionCommand[] = [];
    const broker = createRtcBroker({
      fallback: new StubRtcSessionHandler(),
      sendCommand: (command) => {
        sent.push(command);
        return true;
      },
    });
    broker.stopSession({ sessionId: "sess-1", cameraId: "computer_webcam" });
    expect(sent[0]).toMatchObject({ kind: "stop", offer: null });
    expect(broker.pendingCount()).toBe(0);
  });
});
