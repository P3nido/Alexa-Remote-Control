import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALEXA_ACTIONS, AlexaCommandAckSchema, type AlexaAction, type AlexaCommandAck } from "@remoterelay/shared";
import { INVALID_COMMANDS, OVERSIZED_META_COMMAND, VALID_COMMANDS } from "../../fixtures/mqtt-commands/index.js";
import { bringOnline, createE2e, createFakeUserApp, injectRaw, waitFor, type E2eContext } from "./helpers.js";

let ctx: E2eContext;
let publishCount = 0;
beforeAll(async () => {
  ctx = await createE2e();
  await bringOnline(ctx);
});
afterAll(async () => {
  await ctx?.close();
});

/** Publish a fixture through the cloud and wait for the ack on the ack topic. */
async function publishFixture(action: AlexaAction): Promise<AlexaCommandAck> {
  const wire = VALID_COMMANDS[action];
  // fixture ids are reused across describes (the cloud keeps every ack), so make each publish unique
  const commandId = `${wire.commandId}.${++publishCount}`;
  await ctx.cloud.publishCommand(ctx.device.id, { ...wire, commandId });
  return ctx.cloud.waitForAck(ctx.device.id, commandId, 8000);
}

function expectEcho(ack: AlexaCommandAck, action: AlexaAction): void {
  const wire = VALID_COMMANDS[action];
  expect(AlexaCommandAckSchema.safeParse(ack).success).toBe(true);
  expect(ack.commandId?.startsWith(`${wire.commandId}.`)).toBe(true);
  expect(ack.action).toBe(action);
  expect(ack.correlationToken).toBe(wire.correlationToken);
  expect(ack.requestId).toBe(wire.requestId);
  expect(ack.deviceId).toBe(ctx.device.id);
  expect(ack.thingName).toBe(ctx.host.getAlexaStatus().thingName);
  expect(ack.topic).toBe(ctx.host.getAlexaStatus().topics?.command);
}

describe("provisioning + connection", () => {
  it("is provisioned and connected to the broker", () => {
    const status = ctx.host.getAlexaStatus();
    expect(status).toMatchObject({ enabled: true, provisioned: true, mqttState: "connected" });
    expect(status.thingName).toBe(`rr-thing-${ctx.device.id}`);
    expect(ctx.host.getState().powerDryRun).toBe(true);
  });
});

describe("all 8 actions, no user app attached", () => {
  it("covers every Alexa action with a fixture", () => {
    expect(Object.keys(VALID_COMMANDS).sort()).toEqual([...ALEXA_ACTIONS].sort());
  });

  it("power.turn_off -> SUCCEEDED dry_run, no process spawned", async () => {
    const ack = await publishFixture("power.turn_off");
    expectEcho(ack, "power.turn_off");
    expect(ack.status).toBe("SUCCEEDED");
    expect(ack.result.executionStatus).toBe("dry_run");
    expect(ack.errorCode).toBeNull();
    expect(ack.powerState?.state).toBe("on");
    expect(ctx.powerRunner.calls).toHaveLength(0);
  });

  it("power.turn_on -> UNSUPPORTED POWER_ON_REQUIRES_EXTERNAL_SENDER", async () => {
    const ack = await publishFixture("power.turn_on");
    expectEcho(ack, "power.turn_on");
    expect(ack.status).toBe("UNSUPPORTED");
    expect(ack.errorCode).toBe("POWER_ON_REQUIRES_EXTERNAL_SENDER");
  });

  it.each(["remote.key", "shortcut.run"] as const)("%s -> UNSUPPORTED NOT_IMPLEMENTED by default", async (action) => {
    const ack = await publishFixture(action);
    expectEcho(ack, action);
    expect(ack.status).toBe("UNSUPPORTED");
    expect(ack.errorCode).toBe("NOT_IMPLEMENTED");
  });

  it.each(["source.select", "camera.snapshot", "camera.capture.set", "camera.rtc_session.offer"] as const)(
    "%s -> FAILED USER_SESSION_UNAVAILABLE",
    async (action) => {
      const ack = await publishFixture(action);
      expectEcho(ack, action);
      expect(ack.status).toBe("FAILED");
      expect(ack.errorCode).toBe("USER_SESSION_UNAVAILABLE");
    },
  );
});

describe("user-session actions with an attached user app", () => {
  const app = createFakeUserApp();
  beforeAll(() => {
    ctx.host.attachUserApp(app.handler);
  });
  afterAll(() => {
    ctx.host.attachUserApp(null);
  });

  it("source.select -> SUCCEEDED and proxied as source.selection.set", async () => {
    const ack = await publishFixture("source.select");
    expectEcho(ack, "source.select");
    expect(ack.status).toBe("SUCCEEDED");
    const seen = app.seen.find((r) => r.commandName === "source.selection.set");
    expect(seen?.args).toEqual({ sourceId: 2 });
    expect(seen?.origin).toBe("alexa_mqtt");
  });

  it("camera.snapshot -> SUCCEEDED with a snapshot", async () => {
    const ack = await publishFixture("camera.snapshot");
    expectEcho(ack, "camera.snapshot");
    expect(ack.status).toBe("SUCCEEDED");
    expect(ack.snapshot?.mimeType).toBe("image/jpeg");
    expect(ack.snapshot?.cameraId).toBe("computer_webcam");
    expect(app.seen.some((r) => r.commandName === "media.camera.snapshot")).toBe(true);
  });

  it("camera.capture.set on the screen camera -> media.screen.capture.set, enabled true", async () => {
    const ack = await publishFixture("camera.capture.set");
    expectEcho(ack, "camera.capture.set");
    expect(ack.status).toBe("SUCCEEDED");
    const seen = app.seen.find((r) => r.commandName === "media.screen.capture.set");
    expect(seen?.args).toEqual({ cameraId: "computer_screen", enabled: true });
    expect(app.camera.isCaptureEnabled("computer_screen")).toBe(true);
  });

  it("camera.rtc_session.offer -> SUCCEEDED with an SDP answer", async () => {
    const ack = await publishFixture("camera.rtc_session.offer");
    expectEcho(ack, "camera.rtc_session.offer");
    expect(ack.status).toBe("SUCCEEDED");
    expect(ack.rtcSession?.sessionId).toBe("sess-1");
    expect(ack.rtcSession?.answer?.format).toBe("SDP");
    expect(ack.rtcSession?.answer?.value).toContain("a=x-remoterelay-stub");
  });

  it("still answers remote.key / shortcut.run as NOT_IMPLEMENTED", async () => {
    expect((await publishFixture("remote.key")).errorCode).toBe("NOT_IMPLEMENTED");
    expect((await publishFixture("shortcut.run")).errorCode).toBe("NOT_IMPLEMENTED");
  });
});

describe("malformed and oversized payloads", () => {
  it.each(INVALID_COMMANDS)("INVALID_COMMANDS: $name -> INVALID $expectedErrorCode", async (fixture) => {
    const ack = await injectRaw(ctx, fixture.raw);
    expect(AlexaCommandAckSchema.safeParse(ack).success).toBe(true);
    expect(ack.status).toBe("INVALID");
    expect(ack.errorCode).toBe(fixture.expectedErrorCode);
    expect(ack.deviceId).toBe(ctx.device.id);
    expect(ack.topic).toBe(ctx.host.getAlexaStatus().topics?.command);
    // the ack also travels over the broker to the cloud
    await waitFor(async () => (await ctx.api.devListAcks(ctx.device.id)).some((a) => a.errorCode === fixture.expectedErrorCode));
  });

  it("binary garbage is INVALID_JSON", async () => {
    const ack = await injectRaw(ctx, Buffer.from([0xff, 0xfe, 0x00, 0x01, 0x80]));
    expect(ack.status).toBe("INVALID");
  });

  it("an oversized payload object is accepted and sanitized (power.turn_off still dry-runs)", async () => {
    await ctx.cloud.publishCommand(ctx.device.id, { ...OVERSIZED_META_COMMAND });
    const ack = await ctx.cloud.waitForAck(ctx.device.id, OVERSIZED_META_COMMAND.commandId, 8000);
    expect(ack.status).toBe("SUCCEEDED");
    expect(ack.result.executionStatus).toBe("dry_run");
  });

  it("an enormous commandId and 1 MiB of junk do not crash the pipeline", async () => {
    const huge = JSON.stringify({ commandId: "c".repeat(400), action: "power.turn_off", payload: { note: "z".repeat(1_048_576) } });
    const ack = await injectRaw(ctx, huge);
    expect(AlexaCommandAckSchema.safeParse(ack).success).toBe(true);
    // commandId is capped at 160 chars; either way the host stays alive and acks
    expect(["SUCCEEDED", "INVALID"]).toContain(ack.status);
    expect(ack.commandId === null || ack.commandId.length <= 160).toBe(true);
    const next = await ctx.cloud.publishCommand(ctx.device.id, { action: "power.turn_off" });
    expect((await ctx.cloud.waitForAck(ctx.device.id, next.commandId, 8000)).status).toBe("SUCCEEDED");
  });

  it("an RTC offer with an oversized SDP is truncated to 64 KiB before reaching the user app", async () => {
    const app = createFakeUserApp();
    ctx.host.attachUserApp(app.handler);
    try {
      const sdp = `v=0\r\n${"a=x:".padEnd(100_000, "y")}\r\n`;
      await ctx.cloud.publishCommand(ctx.device.id, {
        commandId: "fx-big-sdp",
        action: "camera.rtc_session.offer",
        payload: { sessionId: "big", cameraId: "computer_webcam", offer: { format: "SDP", value: sdp } },
      });
      const ack = await ctx.cloud.waitForAck(ctx.device.id, "fx-big-sdp", 8000);
      expect(ack.status).toBe("SUCCEEDED");
      const offer = app.seen[0]?.args["offer"];
      const value = typeof offer === "object" && offer !== null && "value" in offer ? String(offer.value) : "";
      expect(value.length).toBeLessThanOrEqual(65_536);
    } finally {
      ctx.host.attachUserApp(null);
    }
  });
});

describe("telemetry", () => {
  it("records ALEXA_MQTT_COMMAND_RESULT daemon events and power_state telemetry", async () => {
    await publishFixture("power.turn_off");
    await waitFor(() =>
      ctx.cloud
        .listTelemetry(ctx.device.id)
        .some((m) => m.kind === "daemon_event" && m.event.type === "ALEXA_MQTT_COMMAND_RESULT"),
    );
    const messages = ctx.cloud.listTelemetry(ctx.device.id);
    expect(messages.some((m) => m.kind === "daemon_event" && m.event.type === "ALEXA_MQTT_READY")).toBe(true);
    expect(messages.some((m) => m.kind === "power_state")).toBe(true);
    expect(ctx.cloud.listRejected(ctx.device.id)).toEqual([]);
    expect(ctx.powerRunner.calls).toHaveLength(0);
  });
});
