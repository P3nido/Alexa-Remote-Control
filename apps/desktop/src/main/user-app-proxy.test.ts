import { describe, expect, it } from "vitest";
import {
  DryRunInputAdapter,
  MockCameraAdapter,
  StaticMeetingPresenceProvider,
  StubRtcSessionHandler,
} from "@remoterelay/core";
import { createDefaultDesktopConfig } from "@remoterelay/core/policy";
import type { DesktopConfig, ServiceCommandRequest } from "@remoterelay/shared";
import { createLiveCaptureStore } from "./controller/live-capture.js";
import { createUserAppProxy } from "./user-app-proxy.js";

function setup(configPatch: Partial<DesktopConfig> = {}) {
  let config: DesktopConfig = {
    ...createDefaultDesktopConfig({ cloudDeviceId: "pc-1" }),
    shortcutsApps: [{ id: "sc-1", name: "Browser", type: "web_url", target: "https://example.test/" }],
    ...configPatch,
  };
  const input = new DryRunInputAdapter();
  const camera = new MockCameraAdapter();
  const liveCapture = createLiveCaptureStore();
  const proxy = createUserAppProxy({
    loadConfig: async () => config,
    setActiveSource: async (sourceId) => {
      config = { ...config, activeSourceId: sourceId };
    },
    input,
    camera,
    meeting: new StaticMeetingPresenceProvider(),
    rtc: new StubRtcSessionHandler(),
    liveCapture,
  });
  const call = (commandName: string, args: ServiceCommandRequest["args"], origin: ServiceCommandRequest["origin"] = "alexa_mqtt") =>
    proxy({ commandId: "c1", commandName, args, origin, requestedAt: "2026-01-01T00:00:00.000Z" });
  return { call, input, camera, liveCapture, getConfig: () => config };
}

describe("user-app proxy", () => {
  it("lists sources and switches the active source", async () => {
    const { call, getConfig } = setup();
    const catalog = await call("source.catalog.get", {});
    expect(catalog).toMatchObject({ ok: true, route: "service_proxy_user_app", status: "SUCCEEDED" });
    expect(JSON.stringify(catalog.data)).toContain("Default Source");
    expect(await call("source.selection.get", {})).toMatchObject({ data: { activeSourceId: 1 } });
    expect(await call("source.selection.set", { sourceId: 2 })).toMatchObject({ ok: true, data: { activeSourceId: 2 } });
    expect(getConfig().activeSourceId).toBe(2);
    expect(await call("source.selection.set", { sourceId: 99 })).toMatchObject({ ok: false, errorCode: "SOURCE_NOT_FOUND" });
    expect(await call("source.selection.set", { sourceId: "x" })).toMatchObject({ ok: false, status: "INVALID" });
  });

  it("executes remote keys through the input adapter", async () => {
    const { call, input } = setup();
    const result = await call("remote.key.execute", { keyId: "vol_up" });
    expect(result).toMatchObject({ ok: true, execution: { status: "dry_run" } });
    expect(input.calls).toEqual([{ kind: "key", keyId: "vol_up" }]);
    expect(await call("remote.key.execute", { keyId: "bogus" })).toMatchObject({ ok: false, errorCode: "NOT_FOUND" });
  });

  it("launches configured shortcuts and blocks arbitrary targets from every origin", async () => {
    const { call, input } = setup();
    expect(await call("ui.app.launch", { shortcutId: "sc-1" })).toMatchObject({ ok: true });
    expect(input.calls).toEqual([{ kind: "launch", type: "web_url", target: "https://example.test/" }]);
    expect(await call("ui.app.launch", { shortcutId: "nope" })).toMatchObject({ ok: false, errorCode: "SHORTCUT_NOT_FOUND" });
    expect(await call("ui.app.launch", { type: "terminal_command", target: "calc" })).toMatchObject({
      ok: false,
      status: "REJECTED",
      errorCode: "ORIGIN_NOT_ALLOWED",
    });
    // even a request claiming the local UI origin cannot launch raw targets through the proxy
    expect(await call("ui.app.launch", { type: "app", target: "notepad" }, "desktop_ui")).toMatchObject({
      ok: false,
      errorCode: "ORIGIN_NOT_ALLOWED",
    });
    expect(input.calls).toHaveLength(1);
  });

  it("serves camera and screen commands and tracks live capture", async () => {
    const { call, camera, liveCapture } = setup();
    const snapshot = await call("media.camera.snapshot", { cameraId: "computer_webcam" });
    expect(snapshot.snapshot?.mimeType).toBe("image/jpeg");
    expect(camera.snapshotCalls).toEqual(["computer_webcam"]);
    await call("media.camera.capture.set", { cameraId: "computer_webcam", enabled: true });
    expect(liveCapture.get().webcam.captureEnabled).toBe(true);
    const offer = await call("media.screen.rtc_session.offer", {
      cameraId: "computer_screen",
      sessionId: "s1",
      offer: { format: "SDP", value: "v=0\r\n" },
    });
    expect(offer.rtcSession?.sessionId).toBe("s1");
    expect(offer.rtcSession?.answer?.value).toContain("a=x-remoterelay-stub");
    expect(liveCapture.get().screen).toMatchObject({ active: true, sessionId: "s1" });
    expect(await call("media.camera.snapshot", {})).toMatchObject({ status: "INVALID" });
  });

  it("answers meeting presence and reports unknown commands as unsupported", async () => {
    const { call } = setup();
    expect(await call("meeting.presence.get", {})).toMatchObject({ ok: true, data: { available: false } });
    expect(await call("media.camera.stream", {})).toMatchObject({ ok: false, status: "UNSUPPORTED", errorCode: "NOT_IMPLEMENTED" });
  });
});
