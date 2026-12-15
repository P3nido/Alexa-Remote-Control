import {
  DEFAULT_ALEXA_CAMERA_ID,
  SCREEN_CAMERA_IDS,
  isRecord,
  type AlexaCommand,
  type AlexaCommandMapping,
  type AlexaMappingOptions,
} from "@remoterelay/shared";

export function resolveCameraNamespace(cameraId: string): "media.camera" | "media.screen" {
  return (SCREEN_CAMERA_IDS as readonly string[]).includes(cameraId.trim().toLowerCase())
    ? "media.screen"
    : "media.camera";
}

function snapshotCameraId(payload: unknown): string {
  if (isRecord(payload)) {
    const candidate = payload["cameraId"];
    if (typeof candidate === "string" && candidate.trim() !== "") {
      return candidate.trim().toLowerCase();
    }
  }
  return DEFAULT_ALEXA_CAMERA_ID;
}

export function mapAlexaCommandToServiceCommand(
  command: AlexaCommand,
  options: AlexaMappingOptions = {},
): AlexaCommandMapping {
  const extended = options.extendedRouting === true;
  switch (command.action) {
    case "power.turn_on":
      return {
        kind: "unsupported",
        status: "UNSUPPORTED",
        errorCode: "POWER_ON_REQUIRES_EXTERNAL_SENDER",
        errorMessage: "Power-on cannot be performed by the daemon; send Wake-on-LAN from another device.",
      };
    case "power.turn_off":
      return {
        kind: "service_command",
        commandName: "power.off",
        args: { force: false, serviceOwnedAuthorized: true },
      };
    case "remote.key":
      if (!extended) {
        return {
          kind: "unsupported",
          status: "UNSUPPORTED",
          errorCode: "NOT_IMPLEMENTED",
          errorMessage: "remote.key is not implemented over Alexa in the service-owned runtime.",
        };
      }
      return {
        kind: "service_command",
        commandName: "remote.key.execute",
        args: command.sourceId === null ? { keyId: command.keyId } : { keyId: command.keyId, sourceId: command.sourceId },
      };
    case "shortcut.run":
      if (!extended) {
        return {
          kind: "unsupported",
          status: "UNSUPPORTED",
          errorCode: "NOT_IMPLEMENTED",
          errorMessage: "shortcut.run is not implemented over Alexa in the service-owned runtime.",
        };
      }
      return { kind: "service_command", commandName: "ui.app.launch", args: { shortcutId: command.shortcutId } };
    case "source.select":
      return { kind: "service_command", commandName: "source.selection.set", args: { sourceId: command.sourceId } };
    case "camera.snapshot": {
      const cameraId = snapshotCameraId(command.payload);
      return {
        kind: "service_command",
        commandName: `${resolveCameraNamespace(cameraId)}.snapshot`,
        args: { cameraId },
      };
    }
    case "camera.capture.set": {
      const { cameraId, enabled } = command.payload;
      return {
        kind: "service_command",
        commandName: `${resolveCameraNamespace(cameraId)}.capture.set`,
        args: { cameraId, enabled },
      };
    }
    case "camera.rtc_session.offer": {
      const { cameraId, sessionId, offer } = command.payload;
      return {
        kind: "service_command",
        commandName: `${resolveCameraNamespace(cameraId)}.rtc_session.offer`,
        args: { cameraId, sessionId, offer: { format: offer.format, value: offer.value } },
      };
    }
  }
}
