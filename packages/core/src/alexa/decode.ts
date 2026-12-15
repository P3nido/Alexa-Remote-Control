import {
  ALEXA_ACTIONS,
  COMMAND_LIMITS,
  DEFAULT_ALEXA_CAMERA_ID,
  isRecord,
  normalizeIsoDate,
  normalizePositiveInteger,
  sanitizeMetaObject,
  sanitizeNullableText,
  sanitizeText,
  toBoolean,
  type AlexaAction,
  type AlexaDecodeErrorCode,
  type AlexaDecodeResult,
} from "@remoterelay/shared";

type Failure = Extract<AlexaDecodeResult, { ok: false }>;

function failure(errorCode: AlexaDecodeErrorCode, errorMessage: string, commandId: string | null): Failure {
  return { ok: false, errorCode, errorMessage, commandId };
}

function isAlexaAction(value: string): value is AlexaAction {
  return (ALEXA_ACTIONS as readonly string[]).includes(value);
}

function rawToText(raw: unknown): { text: string } | { object: unknown } {
  if (raw instanceof Uint8Array) {
    return { text: new TextDecoder("utf-8").decode(raw) };
  }
  if (typeof raw === "string") {
    return { text: raw };
  }
  return { object: raw };
}

/** Strict-ish boolean decoder for camera.capture.set; undecidable values yield null. */
function decodeEnabled(value: unknown): boolean | null {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value !== 0 : null;
  }
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (["true", "on", "1", "false", "off", "0"].includes(text)) {
      return toBoolean(text, false);
    }
  }
  return null;
}

function stripNuls(value: string): string {
  return value.split("\u0000").join("");
}

/**
 * Decodes and sanitizes a raw MQTT command payload. Never throws.
 */
export function decodeAlexaCommand(raw: unknown): AlexaDecodeResult {
  const source = rawToText(raw);
  let parsed: unknown;
  if ("text" in source) {
    if (source.text.trim().length === 0) {
      return failure("EMPTY_PAYLOAD", "Command payload is empty.", null);
    }
    try {
      parsed = JSON.parse(source.text) as unknown;
    } catch {
      return failure("INVALID_JSON", "Command payload is not valid JSON.", null);
    }
  } else {
    parsed = source.object;
  }
  if (!isRecord(parsed)) {
    return failure("INVALID_PAYLOAD", "Command payload must be a JSON object.", null);
  }

  const commandId = sanitizeNullableText(parsed["commandId"], COMMAND_LIMITS.maxCommandIdLength);
  if (commandId === null) {
    return failure("INVALID_COMMAND_ID", "commandId is required.", null);
  }

  const action = sanitizeText(parsed["action"], COMMAND_LIMITS.maxActionLength).toLowerCase();
  if (!isAlexaAction(action)) {
    return failure("UNSUPPORTED_ACTION", `Unsupported action "${action}".`, commandId);
  }

  const base = {
    schemaVersion: 1 as const,
    commandId,
    sentAt: normalizeIsoDate(parsed["sentAt"]),
    correlationToken: sanitizeNullableText(parsed["correlationToken"], COMMAND_LIMITS.maxTokenLength),
    requestId: sanitizeNullableText(parsed["requestId"], COMMAND_LIMITS.maxTokenLength),
    requestedBy: sanitizeNullableText(parsed["requestedBy"], COMMAND_LIMITS.maxRequestedByLength),
    keyId: sanitizeNullableText(parsed["keyId"], COMMAND_LIMITS.maxKeyIdLength),
    shortcutId: sanitizeNullableText(parsed["shortcutId"], COMMAND_LIMITS.maxShortcutIdLength),
    sourceId: normalizePositiveInteger(parsed["sourceId"]),
  };
  const rawPayload = parsed["payload"];

  switch (action) {
    case "power.turn_on":
    case "power.turn_off":
    case "camera.snapshot":
      return { ok: true, command: { ...base, action, payload: sanitizeMetaObject(rawPayload) } };
    case "remote.key": {
      if (base.keyId === null) {
        return failure("INVALID_REMOTE_KEY", "remote.key requires keyId.", commandId);
      }
      return { ok: true, command: { ...base, action, keyId: base.keyId, payload: sanitizeMetaObject(rawPayload) } };
    }
    case "shortcut.run": {
      if (base.shortcutId === null) {
        return failure("INVALID_SHORTCUT", "shortcut.run requires shortcutId.", commandId);
      }
      return {
        ok: true,
        command: { ...base, action, shortcutId: base.shortcutId, payload: sanitizeMetaObject(rawPayload) },
      };
    }
    case "source.select": {
      if (base.sourceId === null) {
        return failure("INVALID_SOURCE", "source.select requires a positive integer sourceId.", commandId);
      }
      return { ok: true, command: { ...base, action, sourceId: base.sourceId, payload: sanitizeMetaObject(rawPayload) } };
    }
    case "camera.capture.set": {
      const payload = isRecord(rawPayload) ? rawPayload : {};
      const cameraId = sanitizeText(payload["cameraId"], COMMAND_LIMITS.maxCameraIdLength).toLowerCase();
      const enabled = decodeEnabled(payload["enabled"]);
      if (cameraId === "" || enabled === null) {
        return failure(
          "INVALID_CAMERA_CAPTURE_SET",
          "camera.capture.set requires payload.cameraId and a boolean payload.enabled.",
          commandId,
        );
      }
      return { ok: true, command: { ...base, action, payload: { cameraId, enabled } } };
    }
    case "camera.rtc_session.offer": {
      const payload = isRecord(rawPayload) ? rawPayload : {};
      const cameraId =
        sanitizeText(payload["cameraId"], COMMAND_LIMITS.maxCameraIdLength).toLowerCase() || DEFAULT_ALEXA_CAMERA_ID;
      const sessionId = sanitizeText(payload["sessionId"], COMMAND_LIMITS.maxSessionIdLength);
      const offer = payload["offer"];
      const format = isRecord(offer) ? sanitizeText(offer["format"], 16).toUpperCase() : "";
      const value =
        isRecord(offer) && typeof offer["value"] === "string"
          ? stripNuls(offer["value"]).slice(0, COMMAND_LIMITS.maxSdpLength)
          : "";
      if (sessionId === "" || format !== "SDP" || value.trim() === "") {
        return failure(
          "INVALID_CAMERA_RTC_SESSION",
          "camera.rtc_session.offer requires payload.sessionId and payload.offer {format:\"SDP\", value}.",
          commandId,
        );
      }
      return {
        ok: true,
        command: { ...base, action, payload: { cameraId, sessionId, offer: { format: "SDP", value } } },
      };
    }
  }
}

