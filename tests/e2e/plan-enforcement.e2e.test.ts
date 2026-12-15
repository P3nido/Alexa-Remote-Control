import { afterEach, describe, expect, it } from "vitest";
import { CloudApiError } from "@remoterelay/core";
import { PLAN_LIMITS } from "@remoterelay/shared";
import { bringOnline, createE2e, sendAlexa, serviceRequest, waitFor, E2E_MAC, type E2eContext } from "./helpers.js";

let ctx: E2eContext | null = null;
afterEach(async () => {
  await ctx?.close();
  ctx = null;
});

describe("provisioning gate", () => {
  it("a free user cannot provision (PLAN_REQUIRED) and never connects", async () => {
    ctx = await createE2e({ email: "free@remoterelay.test", password: "free-password" });
    await ctx.host.start();
    await ctx.host.syncAuth(ctx.sync);
    const status = await ctx.host.ensureAlexaProvisioned();
    expect(status.provisioned).toBe(false);
    expect(status.mqttState).not.toBe("connected");
    expect(status.lastError).toContain("PLAN_REQUIRED");
  });

  it("the cloud answers the provision intent with 403 PLAN_REQUIRED for a free user", async () => {
    ctx = await createE2e({ email: "free@remoterelay.test", password: "free-password" });
    const error = await ctx.api
      .createProvisionIntent(ctx.device.id, {
        normalizedMac: E2E_MAC,
        hostFingerprint: "f".repeat(64),
        idempotencyKey: "idem-key-1",
        keyAlgorithm: "RSA_2048",
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CloudApiError);
    expect((error as CloudApiError).httpStatus).toBe(403);
    expect((error as CloudApiError).errorCode).toBe("PLAN_REQUIRED");
  });

  it("an expired paid subscription cannot provision either", async () => {
    ctx = await createE2e();
    ctx.cloud.setUserPlan(ctx.email, { plan: "pro", status: "active", expiresAt: "2020-01-01T00:00:00.000Z" });
    await ctx.host.start();
    await ctx.host.syncAuth(ctx.sync);
    const status = await ctx.host.ensureAlexaProvisioned();
    expect(status.mqttState).not.toBe("connected");
    expect(status.lastError).toContain("PLAN_REQUIRED");
  });
});

describe("command gating after provisioning", () => {
  it("downgrade to free -> power.turn_off is REJECTED PLAN_REQUIRED and nothing runs", async () => {
    ctx = await createE2e();
    await bringOnline(ctx);
    expect((await sendAlexa(ctx, { action: "power.turn_off" })).status).toBe("SUCCEEDED");

    ctx.cloud.setUserPlan(ctx.email, { plan: "free", status: "active", expiresAt: null });
    await ctx.host.syncAuth(ctx.sync); // license refresh
    const ack = await sendAlexa(ctx, { action: "power.turn_off" });
    expect(ack.status).toBe("REJECTED");
    expect(ack.errorCode).toBe("PLAN_REQUIRED");
    expect(ctx.powerRunner.calls).toHaveLength(0);
    // UNSUPPORTED mapping is decided before the license gate
    expect((await sendAlexa(ctx, { action: "power.turn_on" })).status).toBe("UNSUPPORTED");
  });

  it("an expired subscription (pro/active but past expiresAt) blocks paid actions", async () => {
    ctx = await createE2e();
    await bringOnline(ctx);
    ctx.cloud.setUserPlan(ctx.email, { plan: "pro", status: "active", expiresAt: "2020-01-01T00:00:00.000Z" });
    await ctx.host.syncAuth(ctx.sync);
    const ack = await sendAlexa(ctx, { action: "power.turn_off" });
    expect(ack.status).toBe("REJECTED");
    expect(ack.errorCode).toBe("PLAN_REQUIRED");
  });

  it("a canceled/trialing-expired status also blocks", async () => {
    ctx = await createE2e();
    await bringOnline(ctx);
    ctx.cloud.setUserPlan(ctx.email, { plan: "pro", status: "canceled", expiresAt: null });
    await ctx.host.syncAuth(ctx.sync);
    expect((await sendAlexa(ctx, { action: "power.turn_off" })).errorCode).toBe("PLAN_REQUIRED");
  });

  it("re-upgrading restores access after the next license refresh", async () => {
    ctx = await createE2e();
    await bringOnline(ctx);
    ctx.cloud.setUserPlan(ctx.email, { plan: "free", status: "active", expiresAt: null });
    await ctx.host.syncAuth(ctx.sync);
    expect((await sendAlexa(ctx, { action: "power.turn_off" })).status).toBe("REJECTED");
    ctx.cloud.setUserPlan(ctx.email, { plan: "pro", status: "active", expiresAt: null });
    await ctx.host.syncAuth(ctx.sync);
    expect((await sendAlexa(ctx, { action: "power.turn_off" })).status).toBe("SUCCEEDED");
  });
});

describe("plan gating matrix (free vs pro vs ultimate) through executeCommand", () => {
  async function gated(email: string, password: string) {
    ctx = await createE2e({ email, password });
    await ctx.host.start();
    await ctx.host.syncAuth(ctx.sync);
    return ctx;
  }

  it("free: alexa-origin and shutdown/camera commands are REJECTED, desktop UI source commands pass the gate", async () => {
    const c = await gated("free@remoterelay.test", "free-password");
    const alexaSource = await c.host.executeCommand(serviceRequest("source.selection.set", { sourceId: 2 }, "alexa_mqtt"));
    expect(alexaSource).toMatchObject({ status: "REJECTED", errorCode: "PLAN_REQUIRED" });
    const power = await c.host.executeCommand(serviceRequest("power.off", {}, "desktop_ui"));
    expect(power).toMatchObject({ status: "REJECTED", errorCode: "PLAN_REQUIRED" });
    const camera = await c.host.executeCommand(serviceRequest("media.camera.snapshot", { cameraId: "computer_webcam" }));
    expect(camera).toMatchObject({ status: "REJECTED", errorCode: "PLAN_REQUIRED" });
    const ha = await c.host.executeCommand(serviceRequest("source.selection.set", { sourceId: 2 }, "home_assistant"));
    expect(ha).toMatchObject({ status: "REJECTED", errorCode: "PLAN_REQUIRED" });
    // ungated for the local UI: passes the gate and only fails because no user app is attached
    const ui = await c.host.executeCommand(serviceRequest("source.selection.set", { sourceId: 2 }, "desktop_ui"));
    expect(ui).toMatchObject({ status: "FAILED", errorCode: "USER_SESSION_UNAVAILABLE" });
    expect(c.powerRunner.calls).toHaveLength(0);
  });

  it.each([
    ["demo@remoterelay.test", "demo-password"],
    ["ultimate@remoterelay.test", "ultimate-password"],
  ])("paid plan %s passes the gate (power dry-run)", async (email, password) => {
    const c = await gated(email, password);
    const power = await c.host.executeCommand(serviceRequest("power.off", {}, "alexa_mqtt"));
    expect(power.status).toBe("SUCCEEDED");
    expect(power.execution?.status).toBe("dry_run");
    expect(c.powerRunner.calls).toHaveLength(0);
  });

  it("an active Pro trial on a free account unlocks paid actions", async () => {
    const c = await gated("free@remoterelay.test", "free-password");
    await c.api.startProTrial();
    await c.host.syncAuth(c.sync);
    const power = await c.host.executeCommand(serviceRequest("power.off", {}, "alexa_mqtt"));
    expect(power.status).toBe("SUCCEEDED");
  });
});

describe("device limit (maxActiveDevices)", () => {
  it("pro: devices beyond the window are inactive with DEVICE_DISABLED_BY_PLAN and cannot be provisioned", async () => {
    ctx = await createE2e();
    const limit = PLAN_LIMITS.pro.maxActiveDevices;
    const extra = [];
    for (let i = 0; i < limit; i += 1) {
      extra.push(await ctx.api.upsertDevice({ displayName: `Extra ${i}`, platform: "windows", macAddresses: [`02:00:00:00:10:0${i}`] }));
    }
    const devices = await ctx.api.listDevices();
    expect(devices).toHaveLength(limit + 1);
    expect(devices.filter((d) => d.isActive)).toHaveLength(limit);
    const disabled = devices.filter((d) => !d.isActive);
    expect(disabled).toHaveLength(1);
    expect(disabled[0]?.disabledReason).toBe("DEVICE_DISABLED_BY_PLAN");

    // the disabled device cannot be provisioned
    const disabledId = disabled[0]?.id ?? "";
    const error = await ctx.api
      .createProvisionIntent(disabledId, {
        normalizedMac: "02:00:00:00:10:00",
        hostFingerprint: "e".repeat(64),
        idempotencyKey: "idem-limit-1",
        keyAlgorithm: "RSA_2048",
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CloudApiError);
    expect((error as CloudApiError).errorCode).toBe("DEVICE_DISABLED_BY_PLAN");

    // ...and neither can a daemon pointed at it
    const session = ctx.sync.session;
    expect(session).not.toBeNull();
    if (session) {
      await ctx.host.start();
      await ctx.host.syncAuth({ session: { ...session, cloudDeviceId: disabledId } });
      const status = await ctx.host.ensureAlexaProvisioned();
      expect(status.mqttState).not.toBe("connected");
      expect(status.lastError).toContain("DEVICE_DISABLED_BY_PLAN");
    }
  });

  it("deleting an active device frees a slot for the disabled one", async () => {
    ctx = await createE2e();
    const limit = PLAN_LIMITS.pro.maxActiveDevices;
    for (let i = 0; i < limit; i += 1) {
      await ctx.api.upsertDevice({ displayName: `Extra ${i}`, platform: "windows", macAddresses: [`02:00:00:00:20:0${i}`] });
    }
    await waitFor(async () => (await ctx!.api.listDevices()).some((d) => !d.isActive));
    await ctx.api.deleteDevice(ctx.device.id);
    const after = await ctx.api.listDevices();
    expect(after.every((d) => d.isActive)).toBe(true);
  });

  it("free: only one device is active", async () => {
    ctx = await createE2e({ email: "free@remoterelay.test", password: "free-password" });
    await ctx.api.upsertDevice({ displayName: "Second", platform: "windows", macAddresses: ["02:00:00:00:30:01"] });
    const devices = await ctx.api.listDevices();
    expect(devices.filter((d) => d.isActive)).toHaveLength(PLAN_LIMITS.free.maxActiveDevices);
  });
});
