import { describe, expect, it } from "vitest";
import {
  COMMAND_ORIGINS,
  CONTROL_PLANE_COMMANDS,
  SERVICE_OWNED_COMMANDS,
  UNSUPPORTED_POWER_ON_COMMANDS,
  USER_APP_PROXY_COMMANDS,
  USER_APP_PROXY_PREFIXES,
} from "@remoterelay/shared";
import { classifyServiceCommand, requiredFeatureForCommand } from "./index.js";

describe("classifyServiceCommand", () => {
  it("routes every service-owned command to the service", () => {
    for (const name of SERVICE_OWNED_COMMANDS) {
      const decision = classifyServiceCommand(name);
      expect(decision.route, name).toBe("service");
      expect(decision.owner).toBe("system_service");
      expect(decision.sessionRequired).toBe(false);
      expect(decision.reasonCode).toBe("SYSTEM_SERVICE_OWNED");
    }
  });

  it("routes every control-plane command", () => {
    for (const name of CONTROL_PLANE_COMMANDS) {
      const decision = classifyServiceCommand(name);
      expect(decision.route, name).toBe("control_plane");
      expect(decision.reasonCode).toBe("SERVICE_SOURCE_OF_TRUTH");
    }
  });

  it("proxies every user-app command", () => {
    for (const name of USER_APP_PROXY_COMMANDS) {
      const decision = classifyServiceCommand(name, "win32");
      expect(decision.route, name).toBe("service_proxy_user_app");
      expect(decision.sessionRequired).toBe(true);
      expect(decision.reasonCode).toBe("USER_SESSION_REQUIRED");
    }
  });

  it("proxies unknown commands under a proxy prefix", () => {
    for (const prefix of USER_APP_PROXY_PREFIXES) {
      expect(classifyServiceCommand(`${prefix}something.new`).route).toBe("service_proxy_user_app");
    }
  });

  it("uses the TCC reason code on darwin", () => {
    expect(classifyServiceCommand("remote.key.execute", "darwin").reasonCode).toBe("USER_SESSION_OR_TCC_REQUIRED");
    expect(classifyServiceCommand("power.off", "darwin").reasonCode).toBe("SYSTEM_SERVICE_OWNED");
  });

  it("rejects power-on and wol commands", () => {
    for (const name of [...UNSUPPORTED_POWER_ON_COMMANDS, "wol.send", "WOL.anything"]) {
      const decision = classifyServiceCommand(name);
      expect(decision.route, name).toBe("unsupported");
      expect(decision.reasonCode).toBe("POWER_ON_REQUIRES_EXTERNAL_SENDER");
    }
  });

  it("rejects unknown and empty commands", () => {
    expect(classifyServiceCommand("format.disk")).toMatchObject({ route: "unsupported", reasonCode: "UNKNOWN_COMMAND" });
    expect(classifyServiceCommand("")).toMatchObject({ route: "unsupported", reasonCode: "UNKNOWN_COMMAND" });
    expect(classifyServiceCommand("   ").commandName).toBe("");
  });

  it("normalizes case and whitespace", () => {
    const decision = classifyServiceCommand("  Power.Off ");
    expect(decision.commandName).toBe("power.off");
    expect(decision.route).toBe("service");
  });
});

describe("requiredFeatureForCommand", () => {
  it("maps shutdown-like commands to remote_shutdown for every origin", () => {
    for (const name of ["power.off", "power.shutdown", "power.hibernate", "power.suspend", "power.session.execute"]) {
      for (const origin of COMMAND_ORIGINS) {
        expect(requiredFeatureForCommand(name, origin), `${name}/${origin}`).toBe("remote_shutdown");
      }
    }
  });

  it("maps camera/screen/mcp commands to camera_streaming", () => {
    expect(requiredFeatureForCommand("media.camera.snapshot", "alexa_mqtt")).toBe("camera_streaming");
    expect(requiredFeatureForCommand("media.screen.rtc_session.offer", "desktop_ui")).toBe("camera_streaming");
    expect(requiredFeatureForCommand("mcp.screenshot", "test")).toBe("camera_streaming");
  });

  it("does not gate control plane, telemetry, integration or read-only commands", () => {
    const free = [
      ...CONTROL_PLANE_COMMANDS,
      "telemetry.snapshot.get",
      "integration.alexa.runtime",
      "media.capture.devices.list",
      "meeting.presence.get",
      "source.catalog.get",
      "source.selection.get",
    ];
    for (const name of free) {
      expect(requiredFeatureForCommand(name, "alexa_mqtt"), name).toBeNull();
    }
  });

  it("gates other commands by origin", () => {
    expect(requiredFeatureForCommand("source.selection.set", "alexa_mqtt")).toBe("alexa_remote_control");
    expect(requiredFeatureForCommand("remote.key.execute", "alexa_mqtt")).toBe("alexa_remote_control");
    for (const origin of ["home_assistant", "homekit", "matter"] as const) {
      expect(requiredFeatureForCommand("remote.key.execute", origin)).toBe("paid_integrations");
    }
    for (const origin of ["desktop_ui", "service_ipc", "test"] as const) {
      expect(requiredFeatureForCommand("remote.key.execute", origin)).toBeNull();
    }
  });
});
