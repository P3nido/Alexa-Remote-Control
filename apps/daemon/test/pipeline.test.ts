import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { AlexaRuntimeStatusSchema, type AlexaCommandAck } from "@remoterelay/shared";
import { bringOnline, createHarness, okProxyResult, waitFor, type Harness } from "./harness.js";

let harness: Harness | null = null;
afterEach(async () => {
  await harness?.close();
  harness = null;
});

async function send(h: Harness, action: string, extra: Record<string, unknown> = {}): Promise<AlexaCommandAck> {
  const commandId = `t-${randomUUID()}`;
  await h.cloud.publishCommand(h.device.id, { commandId, action, ...extra });
  return h.cloud.waitForAck(h.device.id, commandId, 8000);
}

describe("Alexa MQTT pipeline", () => {
  it("provisions, connects and acks power.turn_off as a dry run", async () => {
    harness = await createHarness();
    const events: string[] = [];
    harness.host.onEvent((event) => events.push(event.type));
    await bringOnline(harness);

    const status = harness.host.getAlexaStatus();
    expect(AlexaRuntimeStatusSchema.safeParse(status).success).toBe(true);
    expect(status).toMatchObject({ enabled: true, provisioned: true, mqttState: "connected" });
    expect(status.thingName).toMatch(/^rr-thing-/);

    const ack = await send(harness, "power.turn_off");
    expect(ack.status).toBe("SUCCEEDED");
    expect(ack.result.executionStatus).toBe("dry_run");
    expect(ack.powerState?.state).toBe("on");
    expect(harness.powerRunner.calls).toHaveLength(0);

    expect(events).toContain("ALEXA_PROVISIONING_SUCCEEDED");
    expect(events).toContain("ALEXA_MQTT_READY");
    expect(events).toContain("POWER_ACTION_DRY_RUN");
    expect(events).toContain("ALEXA_MQTT_COMMAND_RESULT");
    expect(harness.host.getAlexaStatus().commandsHandled).toBe(1);
    expect(harness.host.getAlexaStatus().lastCommand?.status).toBe("SUCCEEDED");
  });

  it("answers power.turn_on with UNSUPPORTED / POWER_ON_REQUIRES_EXTERNAL_SENDER", async () => {
    harness = await createHarness();
    await bringOnline(harness);
    const ack = await send(harness, "power.turn_on");
    expect(ack.status).toBe("UNSUPPORTED");
    expect(ack.errorCode).toBe("POWER_ON_REQUIRES_EXTERNAL_SENDER");
  });

  it("answers an invalid JSON payload with INVALID / INVALID_JSON", async () => {
    harness = await createHarness();
    await bringOnline(harness);
    const acks: AlexaCommandAck[] = [];
    harness.host.onAck((ack) => acks.push(ack));
    const client = harness.mqttClients.at(-1);
    expect(client).toBeDefined();
    // simulate a raw (non-JSON) delivery on the device's command topic
    client?.emit("message", harness.host.getAlexaStatus().topics?.command ?? "", Buffer.from("{not json"), {} as never);
    await waitFor(() => acks.length > 0);
    expect(acks[0]).toMatchObject({ status: "INVALID", errorCode: "INVALID_JSON" });
    // the ack also reaches the cloud
    await waitFor(async () => (await harness!.api.devListAcks(harness!.device.id)).some((a) => a.status === "INVALID"));
  });

  it("fails source.select without a user app and succeeds with an attached handler", async () => {
    harness = await createHarness();
    await bringOnline(harness);

    const failed = await send(harness, "source.select", { sourceId: 2 });
    expect(failed.status).toBe("FAILED");
    expect(failed.errorCode).toBe("USER_SESSION_UNAVAILABLE");

    const seen: string[] = [];
    harness.host.attachUserApp(async (req) => {
      seen.push(req.commandName);
      return okProxyResult(req);
    });
    const ok = await send(harness, "source.select", { sourceId: 2 });
    expect(ok.status).toBe("SUCCEEDED");
    expect(seen).toEqual(["source.selection.set"]);

    harness.host.attachUserApp(null);
    expect((await send(harness, "source.select", { sourceId: 3 })).errorCode).toBe("USER_SESSION_UNAVAILABLE");
  });

  it("maps remote.key to NOT_IMPLEMENTED by default", async () => {
    harness = await createHarness();
    await bringOnline(harness);
    const ack = await send(harness, "remote.key", { keyId: "volume_up" });
    expect(ack.status).toBe("UNSUPPORTED");
    expect(ack.errorCode).toBe("NOT_IMPLEMENTED");
  });

  it("publishes telemetry for command results", async () => {
    harness = await createHarness();
    await bringOnline(harness);
    await send(harness, "power.turn_off");
    await waitFor(() =>
      harness!.cloud
        .listTelemetry(harness!.device.id)
        .some((m) => m.kind === "daemon_event" && m.event.type === "ALEXA_MQTT_COMMAND_RESULT"),
    );
    expect(harness.cloud.listTelemetry(harness.device.id).some((m) => m.kind === "power_state")).toBe(true);
  });

  it("never logs tokens, passwords or private keys", async () => {
    harness = await createHarness();
    await bringOnline(harness);
    await send(harness, "power.turn_off");
    const text = JSON.stringify(harness.logs);
    for (const secret of harness.secrets) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toContain("PRIVATE KEY");
  });
});

describe("provisioning", () => {
  it("surfaces PLAN_REQUIRED for a free user in the Alexa status", async () => {
    harness = await createHarness({ email: "free@remoterelay.test", password: "free-password" });
    await harness.host.start();
    await harness.host.syncAuth(harness.sync);
    const status = await harness.host.ensureAlexaProvisioned();
    expect(status.provisioned).toBe(false);
    expect(status.mqttState).not.toBe("connected");
    expect(status.lastError).toContain("PLAN_REQUIRED");
    expect(harness.host.getAlexaStatus().lastError).toContain("PLAN_REQUIRED");
  });

  it("applies a cooldown after a failed attempt unless forced", async () => {
    harness = await createHarness({ email: "free@remoterelay.test", password: "free-password" });
    await harness.host.start();
    await harness.host.syncAuth(harness.sync);
    const types: string[] = [];
    harness.host.onEvent((event) => types.push(event.type));
    await harness.host.ensureAlexaProvisioned();
    await harness.host.ensureAlexaProvisioned();
    expect(types.filter((t) => t === "ALEXA_PROVISIONING_STARTED")).toHaveLength(1);
    await harness.host.ensureAlexaProvisioned({ force: true });
    expect(types.filter((t) => t === "ALEXA_PROVISIONING_STARTED")).toHaveLength(2);
  });

  it("reuses stored credentials after a restart and clears them on sign-out", async () => {
    harness = await createHarness();
    await bringOnline(harness);
    const firstThing = harness.host.getAlexaStatus().thingName;
    await harness.host.stop();
    expect(harness.host.getAlexaStatus().mqttState).toBe("idle");

    await harness.host.start();
    const status = await harness.host.ensureAlexaProvisioned();
    expect(status.mqttState).toBe("connected");
    expect(status.thingName).toBe(firstThing);

    await harness.host.syncAuth({ session: null });
    const after = harness.host.getAlexaStatus();
    expect(after).toMatchObject({ enabled: false, provisioned: false, mqttState: "disabled" });
    expect(harness.host.getState().signedIn).toBe(false);
  });

  it("rejects gated commands after the plan is downgraded", async () => {
    harness = await createHarness();
    await bringOnline(harness);
    harness.cloud.setUserPlan("demo@remoterelay.test", { plan: "free", status: "active", expiresAt: null });
    await harness.host.syncAuth(harness.sync); // refreshes the license
    const ack = await send(harness, "power.turn_off");
    expect(ack.status).toBe("REJECTED");
    expect(ack.errorCode).toBe("PLAN_REQUIRED");
  });
});
