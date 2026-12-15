import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLOUD_ROUTES, PRO_TRIAL_DURATION_SECONDS, buildCloudPath } from "@remoterelay/shared";
import type { MockCloudHandle } from "../src/index.js";
import { api, field, login, startTestCloud } from "./helpers.js";

let cloud: MockCloudHandle;

beforeEach(async () => {
  cloud = await startTestCloud();
});
afterEach(async () => {
  await cloud.close();
});

const DEMO = ["demo@remoterelay.test", "demo-password"] as const;
const FREE = ["free@remoterelay.test", "free-password"] as const;

describe("server lifecycle", () => {
  it("reports real ports and releases them on close", async () => {
    expect(cloud.httpUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(cloud.mqttUrl).toMatch(/^mqtt:\/\/127\.0\.0\.1:\d+$/);
    expect((await api(cloud, "GET", CLOUD_ROUTES.health)).status).toBe(200);
    const url = cloud.httpUrl;
    await cloud.close();
    await expect(fetch(`${url}${CLOUD_ROUTES.health}`)).rejects.toThrow();
    // a second close is a no-op
    await cloud.close();
  });

  it("rejects unknown routes, wrong methods, bad json and oversized bodies", async () => {
    expect((await api(cloud, "GET", "/nope")).status).toBe(404);
    expect((await api(cloud, "GET", CLOUD_ROUTES.authLogin)).status).toBe(405);
    const badJson = await api(cloud, "POST", CLOUD_ROUTES.authLogin, { rawBody: "{not json" });
    expect(badJson.status).toBe(400);
    expect(field<string>(badJson.body, "error")).toBe("invalid_json");
    const invalid = await api(cloud, "POST", CLOUD_ROUTES.authLogin, { body: { email: "x" } });
    expect(invalid.status).toBe(400);
    expect(field<string>(invalid.body, "error")).toBe("invalid_request");
    const big = await api(cloud, "POST", CLOUD_ROUTES.authLogin, { rawBody: JSON.stringify({ pad: "x".repeat(300_000) }) });
    expect(big.status).toBe(413);
    expect((await api(cloud, "GET", CLOUD_ROUTES.meProfile)).status).toBe(401);
    expect((await api(cloud, "GET", CLOUD_ROUTES.meProfile, { token: "bogus" })).status).toBe(401);
  });

  it("serves the tiny HTML pages", async () => {
    for (const path of ["/device", "/billing", "/pricing", "/legal", "/apps/windows"]) {
      const res = await api(cloud, "GET", path);
      expect(res.status, path).toBe(200);
      expect(String(res.body)).toContain("<html");
    }
    expect((await api(cloud, "GET", "/apps/<script>")).status).toBe(404);
  });
});

describe("auth", () => {
  it("logs in with a good password and refuses a bad one", async () => {
    const ok = await api(cloud, "POST", CLOUD_ROUTES.authLogin, { body: { email: DEMO[0], password: DEMO[1] } });
    expect(ok.status).toBe(200);
    expect(field<string>(ok.body, "tokenType")).toBe("Bearer");
    expect(field<string>(ok.body, "userEmail")).toBe(DEMO[0]);
    const bad = await api(cloud, "POST", CLOUD_ROUTES.authLogin, { body: { email: DEMO[0], password: "nope" } });
    expect(bad.status).toBe(401);
    const unknown = await api(cloud, "POST", CLOUD_ROUTES.authLogin, { body: { email: "who@remoterelay.test", password: "x" } });
    expect(unknown.status).toBe(401);
  });

  it("refreshes tokens and rejects an unknown refresh token", async () => {
    const first = (await api(cloud, "POST", CLOUD_ROUTES.authLogin, { body: { email: DEMO[0], password: DEMO[1] } })).body;
    const refreshed = await api(cloud, "POST", CLOUD_ROUTES.authRefresh, {
      body: { refreshToken: field<string>(first, "refreshToken") },
    });
    expect(refreshed.status).toBe(200);
    const newToken = field<string>(refreshed.body, "accessToken");
    expect(newToken).not.toBe(field<string>(first, "accessToken"));
    expect((await api(cloud, "GET", CLOUD_ROUTES.meProfile, { token: newToken })).status).toBe(200);
    expect((await api(cloud, "POST", CLOUD_ROUTES.authRefresh, { body: { refreshToken: "bogus" } })).status).toBe(401);
  });

  it("expires access tokens after the ttl", async () => {
    await cloud.close();
    let nowMs = Date.parse("2026-03-01T00:00:00.000Z");
    cloud = await startTestCloud({ tokenTtlSeconds: 60, clock: { now: () => new Date(nowMs) } });
    const token = await login(cloud, DEMO[0], DEMO[1]);
    expect((await api(cloud, "GET", CLOUD_ROUTES.meProfile, { token })).status).toBe(200);
    nowMs += 61_000;
    expect((await api(cloud, "GET", CLOUD_ROUTES.meProfile, { token })).status).toBe(401);
  });

  it("runs the device code flow: pending, approve, token (once)", async () => {
    const start = await api(cloud, "POST", CLOUD_ROUTES.authDeviceStart, { body: { clientName: "test pc" } });
    expect(start.status).toBe(200);
    const deviceCode = field<string>(start.body, "deviceCode");
    const userCode = field<string>(start.body, "userCode");
    expect(field<string>(start.body, "verificationUri")).toBe(`${cloud.httpUrl}/device`);
    expect(field<string>(start.body, "verificationUriComplete")).toContain(encodeURIComponent(userCode));

    expect(String((await api(cloud, "GET", "/device")).body)).toContain(userCode);

    const pending = await api(cloud, "POST", CLOUD_ROUTES.authDeviceToken, { body: { deviceCode } });
    expect(pending.status).toBe(400);
    expect(field<string>(pending.body, "error")).toBe("authorization_pending");

    expect((await api(cloud, "POST", CLOUD_ROUTES.authDeviceApprove, { body: { userCode } })).status).toBe(401);
    const token = await login(cloud, FREE[0], FREE[1]);
    expect((await api(cloud, "POST", CLOUD_ROUTES.authDeviceApprove, { token, body: { userCode: "ZZZZ-ZZZZ" } })).status).toBe(404);
    // lower case / missing dash are tolerated
    const approve = await api(cloud, "POST", CLOUD_ROUTES.authDeviceApprove, {
      token,
      body: { userCode: userCode.toLowerCase().replace("-", "") },
    });
    expect(approve.status).toBe(200);

    const done = await api(cloud, "POST", CLOUD_ROUTES.authDeviceToken, { body: { deviceCode } });
    expect(done.status).toBe(200);
    expect(field<string>(done.body, "userEmail")).toBe(FREE[0]);
    const again = await api(cloud, "POST", CLOUD_ROUTES.authDeviceToken, { body: { deviceCode } });
    expect(again.status).toBe(400);
    expect(field<string>(again.body, "error")).toBe("invalid_grant");
  });

  it("reports expired device codes", async () => {
    await cloud.close();
    let nowMs = Date.parse("2026-03-01T00:00:00.000Z");
    cloud = await startTestCloud({ clock: { now: () => new Date(nowMs) } });
    const start = await api(cloud, "POST", CLOUD_ROUTES.authDeviceStart, { body: { clientName: "pc" } });
    nowMs += 601_000;
    const res = await api(cloud, "POST", CLOUD_ROUTES.authDeviceToken, {
      body: { deviceCode: field<string>(start.body, "deviceCode") },
    });
    expect(field<string>(res.body, "error")).toBe("expired_token");
  });
});

describe("profile, license, billing", () => {
  it("returns and updates the profile (location, legal acceptance)", async () => {
    const token = await login(cloud, DEMO[0], DEMO[1]);
    const profile = await api(cloud, "GET", CLOUD_ROUTES.meProfile, { token });
    expect(field<string>(profile.body, "email")).toBe(DEMO[0]);
    expect(field<string | null>(profile.body, "legalAcceptedAt")).toBeNull();

    const located = await api(cloud, "PUT", CLOUD_ROUTES.meProfileLocation, { token, body: { country: "de" } });
    expect(field<string>(located.body, "country")).toBe("DE");
    expect((await api(cloud, "PUT", CLOUD_ROUTES.meProfileLocation, { token, body: { country: "deu" } })).status).toBe(400);

    const accepted = await api(cloud, "POST", CLOUD_ROUTES.meProfileLegalAcceptance, { token, body: { version: "2026-01" } });
    expect(accepted.status).toBe(200);
    expect(field<string>(accepted.body, "legalAcceptedVersion")).toBe("2026-01");
    expect(field<string | null>(accepted.body, "legalAcceptedAt")).not.toBeNull();
  });

  it("reports licenses per plan", async () => {
    const pro = await api(cloud, "GET", CLOUD_ROUTES.meLicense, { token: await login(cloud, DEMO[0], DEMO[1]) });
    expect(pro.body).toMatchObject({ plan: "pro", basePlan: "pro", status: "active", maxActiveDevices: 3, maxCustomSources: 20, trial: null });
    const free = await api(cloud, "GET", CLOUD_ROUTES.meLicense, { token: await login(cloud, FREE[0], FREE[1]) });
    expect(free.body).toMatchObject({ plan: "free", maxActiveDevices: 1, trialUsed: false });
    const ultimate = await api(cloud, "GET", CLOUD_ROUTES.meLicense, {
      token: await login(cloud, "ultimate@remoterelay.test", "ultimate-password"),
    });
    expect(ultimate.body).toMatchObject({ plan: "ultimate", maxActiveDevices: 10, maxCustomSources: 40 });
  });

  it("starts the 2 hour Pro trial once and lets it lapse", async () => {
    await cloud.close();
    let nowMs = Date.parse("2026-03-01T00:00:00.000Z");
    cloud = await startTestCloud({ tokenTtlSeconds: 86_400, clock: { now: () => new Date(nowMs) } });
    const token = await login(cloud, FREE[0], FREE[1]);
    const started = await api(cloud, "POST", CLOUD_ROUTES.meTrialStart, { token });
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({
      plan: "pro",
      basePlan: "free",
      status: "trialing",
      trialUsed: true,
      maxActiveDevices: 3,
      trial: { active: true, remainingSeconds: PRO_TRIAL_DURATION_SECONDS, basePlan: "free" },
    });
    expect(PRO_TRIAL_DURATION_SECONDS).toBe(7200);

    const second = await api(cloud, "POST", CLOUD_ROUTES.meTrialStart, { token });
    expect(second.status).toBe(409);
    expect(field<string>(second.body, "error")).toBe("TRIAL_ALREADY_USED");

    nowMs += (PRO_TRIAL_DURATION_SECONDS + 1) * 1000;
    const after = await api(cloud, "GET", CLOUD_ROUTES.meLicense, { token });
    expect(after.body).toMatchObject({ plan: "free", trialUsed: true, maxActiveDevices: 1, trial: { active: false, remainingSeconds: 0 } });

    const paid = await api(cloud, "POST", CLOUD_ROUTES.meTrialStart, { token: await login(cloud, DEMO[0], DEMO[1]) });
    expect(paid.status).toBe(409);
    expect(field<string>(paid.body, "error")).toBe("TRIAL_NOT_AVAILABLE");
  });

  it("returns billing info", async () => {
    const res = await api(cloud, "GET", CLOUD_ROUTES.meBilling, { token: await login(cloud, DEMO[0], DEMO[1]) });
    expect(res.body).toMatchObject({
      plan: "pro",
      status: "active",
      cancelAtPeriodEnd: false,
      managementUrl: `${cloud.httpUrl}/billing`,
      pricingUrl: `${cloud.httpUrl}/pricing`,
    });
  });

  it("applies dev plan changes (handle and HTTP route)", async () => {
    const token = await login(cloud, FREE[0], FREE[1]);
    cloud.setUserPlan(FREE[0], { plan: "pro", status: "active", expiresAt: null });
    expect((await api(cloud, "GET", CLOUD_ROUTES.meLicense, { token })).body).toMatchObject({ plan: "pro", maxActiveDevices: 3 });
    const viaHttp = await api(cloud, "PUT", buildCloudPath(CLOUD_ROUTES.devSetPlan, { email: FREE[0] }), {
      token,
      body: { plan: "ultimate", status: "active", expiresAt: null },
    });
    expect(viaHttp.body).toMatchObject({ plan: "ultimate", maxCustomSources: 40 });
    // expired pro behaves like free
    cloud.setUserPlan(FREE[0], { plan: "pro", status: "active", expiresAt: "2000-01-01T00:00:00.000Z" });
    expect((await api(cloud, "GET", CLOUD_ROUTES.meLicense, { token })).body).toMatchObject({ maxActiveDevices: 1 });
    expect(() => cloud.setUserPlan("nobody@remoterelay.test", { plan: "pro", status: "active", expiresAt: null })).toThrow();
  });

  it("tracks interaction events", async () => {
    const token = await login(cloud, DEMO[0], DEMO[1]);
    const at = "2026-03-01T10:00:00.000Z";
    const res = await api(cloud, "POST", CLOUD_ROUTES.meInteractionEvents, {
      token,
      body: { events: [{ type: "app_open", at, deviceId: null }, { type: "app_open", at, deviceId: "d1" }] },
    });
    expect(res.body).toMatchObject({ lastInteractionAt: at, counters: { app_open: 2 } });
    expect((await api(cloud, "GET", CLOUD_ROUTES.meInteractionCloudState, { token })).body).toMatchObject({ counters: { app_open: 2 } });
  });
});

describe("devices", () => {
  const deviceBody = (name: string): Record<string, unknown> => ({
    displayName: name,
    platform: "windows",
    macAddresses: ["aa-bb-cc-dd-ee-01"],
  });

  it("supports create, read, update and delete", async () => {
    const token = await login(cloud, DEMO[0], DEMO[1]);
    const created = await api(cloud, "POST", CLOUD_ROUTES.devices, { token, body: deviceBody("Desk") });
    expect(created.status).toBe(201);
    const id = field<string>(created.body, "id");
    expect(created.body).toMatchObject({ isActive: true, activationRank: 1, maxActiveDevices: 3, macAddresses: ["AA:BB:CC:DD:EE:01"] });

    const path = buildCloudPath(CLOUD_ROUTES.device, { deviceId: id });
    expect((await api(cloud, "GET", path, { token })).status).toBe(200);
    const updated = await api(cloud, "PUT", path, { token, body: { ...deviceBody("Desk 2"), localIp: "192.168.1.5" } });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ displayName: "Desk 2", localIp: "192.168.1.5" });

    const list = await api(cloud, "GET", CLOUD_ROUTES.devices, { token });
    expect(field<unknown[]>(list.body, "devices")).toHaveLength(1);

    expect((await api(cloud, "DELETE", path, { token })).status).toBe(200);
    expect((await api(cloud, "GET", path, { token })).status).toBe(404);
    expect((await api(cloud, "DELETE", path, { token })).status).toBe(404);
  });

  it("upserts by id with PUT and rejects unsafe ids", async () => {
    const token = await login(cloud, DEMO[0], DEMO[1]);
    const put = await api(cloud, "PUT", buildCloudPath(CLOUD_ROUTES.device, { deviceId: "my-pc" }), {
      token,
      body: deviceBody("PC"),
    });
    expect(put.status).toBe(201);
    expect(field<string>(put.body, "id")).toBe("my-pc");
    const unsafe = await api(cloud, "PUT", buildCloudPath(CLOUD_ROUTES.device, { deviceId: "a/../#" }), {
      token,
      body: deviceBody("Bad"),
    });
    expect(unsafe.status).toBe(400);
  });

  it("does not expose devices of other accounts", async () => {
    const demo = await login(cloud, DEMO[0], DEMO[1]);
    const free = await login(cloud, FREE[0], FREE[1]);
    await api(cloud, "PUT", buildCloudPath(CLOUD_ROUTES.device, { deviceId: "shared-id" }), { token: demo, body: deviceBody("Mine") });
    expect((await api(cloud, "GET", buildCloudPath(CLOUD_ROUTES.device, { deviceId: "shared-id" }), { token: free })).status).toBe(404);
    expect((await api(cloud, "PUT", buildCloudPath(CLOUD_ROUTES.device, { deviceId: "shared-id" }), { token: free, body: deviceBody("Steal") })).status).toBe(409);
    expect((await api(cloud, "DELETE", buildCloudPath(CLOUD_ROUTES.device, { deviceId: "shared-id" }), { token: free })).status).toBe(404);
  });

  it("applies the maxActiveDevices window (free: second device is inactive)", async () => {
    const token = await login(cloud, FREE[0], FREE[1]);
    const first = await api(cloud, "POST", CLOUD_ROUTES.devices, { token, body: deviceBody("One") });
    const second = await api(cloud, "POST", CLOUD_ROUTES.devices, { token, body: deviceBody("Two") });
    expect(first.body).toMatchObject({ isActive: true, activationRank: 1, disabledReason: null, maxActiveDevices: 1 });
    expect(second.body).toMatchObject({ isActive: false, activationRank: 2, disabledReason: "DEVICE_DISABLED_BY_PLAN" });

    // deleting the first promotes the second
    await api(cloud, "DELETE", buildCloudPath(CLOUD_ROUTES.device, { deviceId: field<string>(first.body, "id") }), { token });
    const list = await api(cloud, "GET", CLOUD_ROUTES.devices, { token });
    expect(field<Array<{ isActive: boolean }>>(list.body, "devices")[0]?.isActive).toBe(true);
  });

  it("reports account linking and an unprovisioned alexa integration", async () => {
    const token = await login(cloud, DEMO[0], DEMO[1]);
    expect((await api(cloud, "GET", CLOUD_ROUTES.alexaAccountLinking, { token })).body).toMatchObject({ linked: true, skillEnabled: true });
    await api(cloud, "PUT", buildCloudPath(CLOUD_ROUTES.device, { deviceId: "pc1" }), { token, body: deviceBody("PC") });
    const integration = await api(cloud, "GET", buildCloudPath(CLOUD_ROUTES.deviceAlexaIntegration, { deviceId: "pc1" }), { token });
    expect(integration.body).toMatchObject({ deviceId: "pc1", provisioned: false, iotCore: null, mqtt: null });
    expect((await api(cloud, "GET", buildCloudPath(CLOUD_ROUTES.deviceAlexaIntegration, { deviceId: "zzz" }), { token })).status).toBe(404);
  });
});
