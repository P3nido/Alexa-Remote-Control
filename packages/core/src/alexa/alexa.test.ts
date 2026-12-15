import { describe, expect, it } from "vitest";
import {
  ACK_STATUSES,
  ALEXA_ACTIONS,
  ALEXA_DECODE_ERROR_CODES,
  AlexaCommandAckSchema,
  AlexaCommandSchema,
  COMMAND_LIMITS,
  type AlexaCommand,
  type AlexaDecodeErrorCode,
  type ServiceCommandResult,
} from "@remoterelay/shared";
import {
  buildAckFromServiceResult,
  buildAlexaCommandAck,
  decodeAlexaCommand,
  mapAlexaCommandToServiceCommand,
  resolveCameraNamespace,
} from "./index.js";

function decodeOk(raw: unknown): AlexaCommand {
  const result = decodeAlexaCommand(raw);
  if (!result.ok) {
    throw new Error(`decode failed: ${result.errorCode}`);
  }
  AlexaCommandSchema.parse(result.command);
  return result.command;
}

const offer = { cameraId: "Computer_Webcam", sessionId: "s1", offer: { format: "SDP", value: "v=0\r\n" } };

describe("decodeAlexaCommand", () => {
  it("decodes strings, Uint8Array and objects", () => {
    const body = { commandId: " c1 ", action: "POWER.TURN_OFF", sentAt: "2026-01-01T00:00:00Z", requestedBy: "alexa" };
    const fromObject = decodeOk(body);
    expect(fromObject.commandId).toBe("c1");
    expect(fromObject.action).toBe("power.turn_off");
    expect(fromObject.sentAt).toBe("2026-01-01T00:00:00.000Z");
    expect(decodeOk(JSON.stringify(body))).toEqual(fromObject);
    expect(decodeOk(new TextEncoder().encode(JSON.stringify(body)))).toEqual(fromObject);
  });

  it("produces every decode error code", () => {
    const seen = new Set<AlexaDecodeErrorCode>();
    const cases: unknown[] = [
      "   ",
      new Uint8Array(),
      "{nope",
      "[1,2]",
      42,
      { action: "power.turn_off" },
      { commandId: "   ", action: "power.turn_off" },
      { commandId: "a", action: "launch.missiles" },
      { commandId: "a", action: "remote.key" },
      { commandId: "a", action: "shortcut.run" },
      { commandId: "a", action: "source.select", sourceId: 0 },
      { commandId: "a", action: "camera.rtc_session.offer", payload: { sessionId: "x" } },
      { commandId: "a", action: "camera.capture.set", payload: { cameraId: "c", enabled: "maybe" } },
    ];
    for (const raw of cases) {
      const result = decodeAlexaCommand(raw);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        seen.add(result.errorCode);
      }
    }
    expect([...seen].sort()).toEqual([...ALEXA_DECODE_ERROR_CODES].sort());
  });

  it("echoes commandId in failures when readable", () => {
    const result = decodeAlexaCommand({ commandId: "abc", action: "nope" });
    expect(result).toMatchObject({ ok: false, errorCode: "UNSUPPORTED_ACTION", commandId: "abc" });
    expect(decodeAlexaCommand("{bad")).toMatchObject({ commandId: null });
  });

  it("enforces length limits", () => {
    const command = decodeOk({
      commandId: "x".repeat(500),
      action: "power.turn_on",
      correlationToken: "t".repeat(500),
      requestId: "r".repeat(500),
      requestedBy: "u".repeat(500),
    });
    expect(command.commandId).toHaveLength(COMMAND_LIMITS.maxCommandIdLength);
    expect(command.correlationToken).toHaveLength(256);
    expect(command.requestId).toHaveLength(256);
    expect(command.requestedBy).toHaveLength(120);
  });

  it("sanitizes generic payloads", () => {
    const big: Record<string, unknown> = {};
    for (let index = 0; index < 100; index += 1) {
      big[`k${index}`] = "v".repeat(2000);
    }
    const command = decodeOk({ commandId: "a", action: "camera.snapshot", payload: { ...big, deep: { a: { b: { c: { d: { e: 1 } } } } } } });
    expect(Object.keys(command.payload as object).length).toBeLessThanOrEqual(32);
    expect(Object.values(command.payload as Record<string, unknown>)[0]).toHaveLength(1024);
  });

  it("accepts keyId, shortcutId and sourceId variants", () => {
    expect(decodeOk({ commandId: "a", action: "remote.key", keyId: "volume_up" })).toMatchObject({ keyId: "volume_up" });
    expect(decodeOk({ commandId: "a", action: "shortcut.run", shortcutId: "s1" })).toMatchObject({ shortcutId: "s1" });
    expect(decodeOk({ commandId: "a", action: "source.select", sourceId: 3 })).toMatchObject({ sourceId: 3 });
    expect(decodeOk({ commandId: "a", action: "source.select", sourceId: "4" })).toMatchObject({ sourceId: 4 });
    expect(decodeAlexaCommand({ commandId: "a", action: "source.select", sourceId: "1.5" }).ok).toBe(false);
  });

  it("decodes capture.set encodings", () => {
    const truthy: unknown[] = [true, 1, 5, "on", "1", "TRUE"];
    const falsy: unknown[] = [false, 0, "off", "0", "false"];
    for (const enabled of truthy) {
      expect(decodeOk({ commandId: "a", action: "camera.capture.set", payload: { cameraId: "Cam", enabled } }).payload).toEqual({ cameraId: "cam", enabled: true });
    }
    for (const enabled of falsy) {
      expect(decodeOk({ commandId: "a", action: "camera.capture.set", payload: { cameraId: "cam", enabled } }).payload).toEqual({ cameraId: "cam", enabled: false });
    }
    expect(decodeAlexaCommand({ commandId: "a", action: "camera.capture.set", payload: { enabled: true } }).ok).toBe(false);
  });

  it("decodes rtc offers with defaults, NUL stripping and the SDP cap", () => {
    const command = decodeOk({
      commandId: "a",
      action: "camera.rtc_session.offer",
      payload: { sessionId: "s".repeat(300), offer: { format: "SDP", value: `v=0\u0000${"a".repeat(70000)}` } },
    });
    if (command.action !== "camera.rtc_session.offer") {
      throw new Error("wrong action");
    }
    expect(command.payload.cameraId).toBe("computer_webcam");
    expect(command.payload.sessionId).toHaveLength(160);
    expect(command.payload.offer.value).toHaveLength(COMMAND_LIMITS.maxSdpLength);
    expect(command.payload.offer.value.includes("\u0000")).toBe(false);
    const bad = decodeAlexaCommand({ commandId: "a", action: "camera.rtc_session.offer", payload: { ...offer, offer: { format: "JSON", value: "x" } } });
    expect(bad).toMatchObject({ ok: false, errorCode: "INVALID_CAMERA_RTC_SESSION" });
  });
});

describe("buildAlexaCommandAck", () => {
  it("builds a schema-valid ack with defaults", () => {
    const ack = buildAlexaCommandAck({ status: "invalid" });
    AlexaCommandAckSchema.parse(ack);
    expect(ack).toMatchObject({ kind: "command_ack", schemaVersion: 1, status: "INVALID", commandId: null });
    expect(ack.result.executionStatus).toBe("UNKNOWN");
  });

  it("maps unknown statuses to FAILED and accepts all known", () => {
    expect(buildAlexaCommandAck({ status: "weird" }).status).toBe("FAILED");
    for (const status of ACK_STATUSES) {
      expect(buildAlexaCommandAck({ status }).status).toBe(status);
    }
  });

  it("truncates fields and strips snapshot whitespace", () => {
    const ack = buildAlexaCommandAck({
      status: "SUCCEEDED",
      receivedAt: new Date("2026-01-01T00:00:00Z"),
      execution: { status: "completed", exitCode: 0, stdout: "o".repeat(900), stderr: "e".repeat(900) },
      errorCode: "C".repeat(200),
      errorMessage: "M".repeat(600),
      snapshot: { cameraId: "c", mimeType: "image/jpeg", encoding: "base64", imageBase64: `AB CD\n${"A".repeat(200000)}`, byteLength: 1, capturedAt: null },
    });
    AlexaCommandAckSchema.parse(ack);
    expect(ack.receivedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(ack.result.stdout).toHaveLength(512);
    expect(ack.result.stderr).toHaveLength(512);
    expect(ack.errorCode).toHaveLength(80);
    expect(ack.errorMessage).toHaveLength(256);
    expect(ack.snapshot?.imageBase64.startsWith("ABCDAAA")).toBe(true);
    expect(ack.snapshot?.imageBase64).toHaveLength(96 * 1024);
  });

  it("builds from a service result", () => {
    const command = decodeOk({ commandId: "c9", action: "power.turn_off", correlationToken: "tok", requestId: "req" });
    const result: ServiceCommandResult = {
      commandId: "c9",
      commandName: "power.off",
      ok: true,
      route: "service",
      status: "SUCCEEDED",
      errorCode: null,
      errorMessage: null,
      execution: { status: "dry_run", exitCode: null, stdout: "dry", stderr: "" },
      data: null,
      snapshot: null,
      rtcSession: null,
      powerState: { state: "on", updatedAt: null, reason: "dry-run" },
    };
    const ack = buildAckFromServiceResult({
      command,
      result,
      credentials: { deviceId: "d", thingName: "t" },
      topic: "rr/v1/devices/t/ack",
      receivedAt: "2026-01-01T00:00:00Z",
    });
    expect(ack).toMatchObject({ commandId: "c9", action: "power.turn_off", correlationToken: "tok", requestId: "req", deviceId: "d", thingName: "t", status: "SUCCEEDED" });
    expect(ack.result.executionStatus).toBe("dry_run");
    expect(ack.powerState?.state).toBe("on");
  });
});

describe("mapAlexaCommandToServiceCommand", () => {
  const samples: Record<(typeof ALEXA_ACTIONS)[number], unknown> = {
    "power.turn_on": { commandId: "a", action: "power.turn_on" },
    "power.turn_off": { commandId: "a", action: "power.turn_off" },
    "remote.key": { commandId: "a", action: "remote.key", keyId: "mute", sourceId: 2 },
    "shortcut.run": { commandId: "a", action: "shortcut.run", shortcutId: "s1" },
    "source.select": { commandId: "a", action: "source.select", sourceId: 5 },
    "camera.snapshot": { commandId: "a", action: "camera.snapshot" },
    "camera.capture.set": { commandId: "a", action: "camera.capture.set", payload: { cameraId: "computer_webcam", enabled: "on" } },
    "camera.rtc_session.offer": { commandId: "a", action: "camera.rtc_session.offer", payload: offer },
  };

  it("covers all 8 actions by default", () => {
    expect(mapAlexaCommandToServiceCommand(decodeOk(samples["power.turn_on"]))).toMatchObject({ kind: "unsupported", errorCode: "POWER_ON_REQUIRES_EXTERNAL_SENDER", status: "UNSUPPORTED" });
    expect(mapAlexaCommandToServiceCommand(decodeOk(samples["power.turn_off"]))).toEqual({ kind: "service_command", commandName: "power.off", args: { force: false, serviceOwnedAuthorized: true } });
    expect(mapAlexaCommandToServiceCommand(decodeOk(samples["remote.key"]))).toMatchObject({ kind: "unsupported", errorCode: "NOT_IMPLEMENTED" });
    expect(mapAlexaCommandToServiceCommand(decodeOk(samples["shortcut.run"]))).toMatchObject({ kind: "unsupported", errorCode: "NOT_IMPLEMENTED" });
    expect(mapAlexaCommandToServiceCommand(decodeOk(samples["source.select"]))).toEqual({ kind: "service_command", commandName: "source.selection.set", args: { sourceId: 5 } });
    expect(mapAlexaCommandToServiceCommand(decodeOk(samples["camera.snapshot"]))).toEqual({ kind: "service_command", commandName: "media.camera.snapshot", args: { cameraId: "computer_webcam" } });
    expect(mapAlexaCommandToServiceCommand(decodeOk(samples["camera.capture.set"]))).toEqual({ kind: "service_command", commandName: "media.camera.capture.set", args: { cameraId: "computer_webcam", enabled: true } });
    const rtc = mapAlexaCommandToServiceCommand(decodeOk(samples["camera.rtc_session.offer"]));
    expect(rtc).toMatchObject({ kind: "service_command", commandName: "media.camera.rtc_session.offer", args: { cameraId: "computer_webcam", sessionId: "s1" } });
  });

  it("extendedRouting maps remote.key and shortcut.run", () => {
    const options = { extendedRouting: true };
    expect(mapAlexaCommandToServiceCommand(decodeOk(samples["remote.key"]), options)).toEqual({ kind: "service_command", commandName: "remote.key.execute", args: { keyId: "mute", sourceId: 2 } });
    expect(mapAlexaCommandToServiceCommand(decodeOk({ commandId: "a", action: "remote.key", keyId: "mute" }), options)).toEqual({ kind: "service_command", commandName: "remote.key.execute", args: { keyId: "mute" } });
    expect(mapAlexaCommandToServiceCommand(decodeOk(samples["shortcut.run"]), options)).toEqual({ kind: "service_command", commandName: "ui.app.launch", args: { shortcutId: "s1" } });
    expect(mapAlexaCommandToServiceCommand(decodeOk(samples["power.turn_on"]), options)).toMatchObject({ kind: "unsupported" });
    expect(mapAlexaCommandToServiceCommand(decodeOk(samples["source.select"]), options)).toMatchObject({ kind: "service_command" });
  });

  it("routes computer_screen to media.screen.*", () => {
    expect(resolveCameraNamespace("computer_screen")).toBe("media.screen");
    expect(resolveCameraNamespace("computer_webcam")).toBe("media.camera");
    expect(mapAlexaCommandToServiceCommand(decodeOk({ commandId: "a", action: "camera.snapshot", payload: { cameraId: "Computer_Screen" } }))).toMatchObject({ commandName: "media.screen.snapshot", args: { cameraId: "computer_screen" } });
    expect(mapAlexaCommandToServiceCommand(decodeOk({ commandId: "a", action: "camera.capture.set", payload: { cameraId: "computer_screen", enabled: false } }))).toMatchObject({ commandName: "media.screen.capture.set" });
    expect(mapAlexaCommandToServiceCommand(decodeOk({ commandId: "a", action: "camera.rtc_session.offer", payload: { ...offer, cameraId: "computer_screen" } }))).toMatchObject({ commandName: "media.screen.rtc_session.offer" });
  });
});
