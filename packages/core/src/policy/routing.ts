import {
  CONTROL_PLANE_COMMANDS,
  SERVICE_OWNED_COMMANDS,
  UNSUPPORTED_COMMAND_PREFIXES,
  UNSUPPORTED_POWER_ON_COMMANDS,
  USER_APP_PROXY_COMMANDS,
  USER_APP_PROXY_PREFIXES,
  type CommandOrigin,
  type PlanFeature,
  type RoutingDecision,
} from "@remoterelay/shared";

function includes(list: readonly string[], value: string): boolean {
  return list.includes(value);
}

function startsWithAny(prefixes: readonly string[], value: string): boolean {
  return prefixes.some((prefix) => value.startsWith(prefix));
}

/**
 * Decides which side executes an internal service command.
 * Order: power-on/wol -> control plane -> service owned -> user app (list or prefix) -> unknown.
 */
export function classifyServiceCommand(commandName: string, platform?: string): RoutingDecision {
  const name = typeof commandName === "string" ? commandName.trim().toLowerCase() : "";

  if (includes(UNSUPPORTED_POWER_ON_COMMANDS, name) || startsWithAny(UNSUPPORTED_COMMAND_PREFIXES, name)) {
    return {
      route: "unsupported",
      owner: "system_service",
      sessionRequired: false,
      commandName: name,
      reasonCode: "POWER_ON_REQUIRES_EXTERNAL_SENDER",
    };
  }
  if (includes(CONTROL_PLANE_COMMANDS, name)) {
    return {
      route: "control_plane",
      owner: "shared",
      sessionRequired: false,
      commandName: name,
      reasonCode: "SERVICE_SOURCE_OF_TRUTH",
    };
  }
  if (includes(SERVICE_OWNED_COMMANDS, name)) {
    return {
      route: "service",
      owner: "system_service",
      sessionRequired: false,
      commandName: name,
      reasonCode: "SYSTEM_SERVICE_OWNED",
    };
  }
  if (includes(USER_APP_PROXY_COMMANDS, name) || startsWithAny(USER_APP_PROXY_PREFIXES, name)) {
    return {
      route: "service_proxy_user_app",
      owner: "shared",
      sessionRequired: true,
      commandName: name,
      reasonCode: platform === "darwin" ? "USER_SESSION_OR_TCC_REQUIRED" : "USER_SESSION_REQUIRED",
    };
  }
  return {
    route: "unsupported",
    owner: "shared",
    sessionRequired: false,
    commandName: name,
    reasonCode: "UNKNOWN_COMMAND",
  };
}

const SHUTDOWN_COMMANDS: readonly string[] = [
  "power.off",
  "power.shutdown",
  "power.hibernate",
  "power.suspend",
  "power.session.execute",
];

const UNGATED_COMMANDS: readonly string[] = [
  "media.capture.devices.list",
  "meeting.presence.get",
  "source.catalog.get",
  "source.selection.get",
];

/** Which paid feature (if any) a command needs, given where it came from. */
export function requiredFeatureForCommand(commandName: string, origin: CommandOrigin): PlanFeature | null {
  const name = typeof commandName === "string" ? commandName.trim().toLowerCase() : "";

  if (includes(SHUTDOWN_COMMANDS, name)) {
    return "remote_shutdown";
  }
  if (name.startsWith("media.camera.") || name.startsWith("media.screen.") || name.startsWith("mcp.")) {
    return "camera_streaming";
  }
  if (
    includes(CONTROL_PLANE_COMMANDS, name) ||
    name.startsWith("telemetry.") ||
    name.startsWith("integration.") ||
    includes(UNGATED_COMMANDS, name)
  ) {
    return null;
  }
  switch (origin) {
    case "alexa_mqtt":
      return "alexa_remote_control";
    case "home_assistant":
    case "homekit":
    case "matter":
      return "paid_integrations";
    case "desktop_ui":
    case "service_ipc":
    case "test":
      return null;
  }
}
