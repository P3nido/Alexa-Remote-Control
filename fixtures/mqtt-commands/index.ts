import type { AlexaAction, AlexaCommandWire, AlexaDecodeErrorCode } from "@remoterelay/shared";

const SENT_AT = "2026-01-01T00:00:00.000Z";

/** One realistic, decodable wire command per Alexa action. */
export const VALID_COMMANDS: Record<AlexaAction, AlexaCommandWire> = {
  "power.turn_on": {
    commandId: "fx-power.turn_on",
    action: "power.turn_on",
    sentAt: SENT_AT,
    correlationToken: "corr-fx-power-turn-on",
    requestId: "req-fx-power-turn-on",
  },
  "power.turn_off": {
    commandId: "fx-power.turn_off",
    action: "power.turn_off",
    sentAt: SENT_AT,
    correlationToken: "corr-fx-power-turn-off",
    requestId: "req-fx-power-turn-off",
  },
  "remote.key": {
    commandId: "fx-remote.key",
    action: "remote.key",
    sentAt: SENT_AT,
    correlationToken: "corr-fx-remote-key",
    requestId: "req-fx-remote-key",
    keyId: "play_pause",
  },
  "shortcut.run": {
    commandId: "fx-shortcut.run",
    action: "shortcut.run",
    sentAt: SENT_AT,
    correlationToken: "corr-fx-shortcut-run",
    requestId: "req-fx-shortcut-run",
    shortcutId: "default-spotify-app",
  },
  "source.select": {
    commandId: "fx-source.select",
    action: "source.select",
    sentAt: SENT_AT,
    correlationToken: "corr-fx-source-select",
    requestId: "req-fx-source-select",
    sourceId: 2,
  },
  "camera.snapshot": {
    commandId: "fx-camera.snapshot",
    action: "camera.snapshot",
    sentAt: SENT_AT,
    correlationToken: "corr-fx-camera-snapshot",
    requestId: "req-fx-camera-snapshot",
    payload: { cameraId: "computer_webcam" },
  },
  "camera.capture.set": {
    commandId: "fx-camera.capture.set",
    action: "camera.capture.set",
    sentAt: SENT_AT,
    correlationToken: "corr-fx-camera-capture-set",
    requestId: "req-fx-camera-capture-set",
    payload: { cameraId: "computer_screen", enabled: "on" },
  },
  "camera.rtc_session.offer": {
    commandId: "fx-camera.rtc_session.offer",
    action: "camera.rtc_session.offer",
    sentAt: SENT_AT,
    correlationToken: "corr-fx-camera-rtc-offer",
    requestId: "req-fx-camera-rtc-offer",
    payload: {
      sessionId: "sess-1",
      cameraId: "computer_webcam",
      offer: {
        format: "SDP",
        value: "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n",
      },
    },
  },
};

export interface InvalidCommandFixture {
  name: string;
  /** Exact string payload handed to the decoder. */
  raw: string;
  expectedErrorCode: AlexaDecodeErrorCode;
}

/** At least one malformed payload per ALEXA_DECODE_ERROR_CODES value. */
export const INVALID_COMMANDS: InvalidCommandFixture[] = [
  { name: "empty payload", raw: "", expectedErrorCode: "EMPTY_PAYLOAD" },
  { name: "truncated JSON", raw: "{not json", expectedErrorCode: "INVALID_JSON" },
  { name: "JSON array instead of object", raw: "[1,2]", expectedErrorCode: "INVALID_PAYLOAD" },
  {
    name: "missing commandId",
    raw: JSON.stringify({ action: "power.turn_off", sentAt: SENT_AT }),
    expectedErrorCode: "INVALID_COMMAND_ID",
  },
  {
    name: "action outside the whitelist",
    raw: JSON.stringify({ commandId: "fx-bad-action", action: "power.explode" }),
    expectedErrorCode: "UNSUPPORTED_ACTION",
  },
  {
    name: "remote.key without keyId",
    raw: JSON.stringify({ commandId: "fx-bad-key", action: "remote.key" }),
    expectedErrorCode: "INVALID_REMOTE_KEY",
  },
  {
    name: "shortcut.run without shortcutId",
    raw: JSON.stringify({ commandId: "fx-bad-shortcut", action: "shortcut.run" }),
    expectedErrorCode: "INVALID_SHORTCUT",
  },
  {
    name: "source.select with sourceId 0",
    raw: JSON.stringify({ commandId: "fx-bad-source", action: "source.select", sourceId: 0 }),
    expectedErrorCode: "INVALID_SOURCE",
  },
  {
    name: "RTC offer without sessionId",
    raw: JSON.stringify({
      commandId: "fx-bad-rtc",
      action: "camera.rtc_session.offer",
      payload: { cameraId: "computer_webcam", offer: { format: "SDP", value: "v=0\r\n" } },
    }),
    expectedErrorCode: "INVALID_CAMERA_RTC_SESSION",
  },
  {
    name: "capture.set with enabled 'maybe'",
    raw: JSON.stringify({
      commandId: "fx-bad-capture",
      action: "camera.capture.set",
      payload: { cameraId: "computer_webcam", enabled: "maybe" },
    }),
    expectedErrorCode: "INVALID_CAMERA_CAPTURE_SET",
  },
];

const WIDE_KEYS: Record<string, number> = Object.fromEntries(
  Array.from({ length: 40 }, (_, index) => [`key${String(index).padStart(2, "0")}`, index]),
);

/** Exceeds the sanitizer limits: nesting depth 6, 40 keys, and a 2000-character string. */
export const OVERSIZED_META_COMMAND: AlexaCommandWire = {
  commandId: "fx-oversized-meta",
  action: "power.turn_off",
  sentAt: SENT_AT,
  correlationToken: "corr-fx-oversized",
  requestId: "req-fx-oversized",
  payload: {
    ...WIDE_KEYS,
    level1: { level2: { level3: { level4: { level5: { level6: "deep" } } } } },
    note: "x".repeat(2000),
  },
};
