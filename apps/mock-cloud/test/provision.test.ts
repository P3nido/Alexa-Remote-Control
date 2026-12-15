import { randomUUID } from "node:crypto";
import forge from "node-forge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLOUD_ROUTES, buildCloudPath, type ProvisionFinalizeResponse } from "@remoterelay/shared";
import type { MockCloudHandle } from "../src/index.js";
import { api, field, login, makeCsr, provisionDevice, startTestCloud } from "./helpers.js";

let cloud: MockCloudHandle;

beforeEach(async () => {
  cloud = await startTestCloud();
});
afterEach(async () => {
  await cloud.close();
});

const intentBody = (): Record<string, unknown> => ({
  normalizedMac: "AA:BB:CC:DD:EE:FF",
  hostFingerprint: "b".repeat(64),
  idempotencyKey: `idem-${randomUUID()}`,
  keyAlgorithm: "RSA_2048",
});

const deviceBody = { displayName: "PC", platform: "windows", macAddresses: ["aa:bb:cc:dd:ee:ff"] };

describe("provision intents", () => {
  it("returns 403 PLAN_REQUIRED for a free user", async () => {
    const token = await login(cloud, "free@remoterelay.test", "free-password");
    await api(cloud, "PUT", buildCloudPath(CLOUD_ROUTES.device, { deviceId: "free-pc" }), { token, body: deviceBody });
    const res = await api(cloud, "POST", buildCloudPath(CLOUD_ROUTES.deviceAlexaProvisionIntents, { deviceId: "free-pc" }), {
      token,
      body: intentBody(),
    });
    expect(res.status).toBe(403);
    expect(field<string>(res.body, "error")).toBe("PLAN_REQUIRED");
  });

  it("returns 403 DEVICE_DISABLED_BY_PLAN for a device outside the active window", async () => {
    const token = await login(cloud, "demo@remoterelay.test", "demo-password"); // pro: 3 active devices
    for (const id of ["d1", "d2", "d3", "d4"]) {
      await api(cloud, "PUT", buildCloudPath(CLOUD_ROUTES.device, { deviceId: id }), { token, body: deviceBody });
    }
    const res = await api(cloud, "POST", buildCloudPath(CLOUD_ROUTES.deviceAlexaProvisionIntents, { deviceId: "d4" }), {
      token,
      body: intentBody(),
    });
    expect(res.status).toBe(403);
    expect(field<string>(res.body, "error")).toBe("DEVICE_DISABLED_BY_PLAN");
    const ok = await api(cloud, "POST", buildCloudPath(CLOUD_ROUTES.deviceAlexaProvisionIntents, { deviceId: "d3" }), {
      token,
      body: intentBody(),
    });
    expect(ok.status).toBe(201);
  });

  it("validates the request body and the device", async () => {
    const token = await login(cloud, "demo@remoterelay.test", "demo-password");
    expect(
      (await api(cloud, "POST", buildCloudPath(CLOUD_ROUTES.deviceAlexaProvisionIntents, { deviceId: "ghost" }), { token, body: intentBody() })).status,
    ).toBe(404);
    await api(cloud, "PUT", buildCloudPath(CLOUD_ROUTES.device, { deviceId: "pc" }), { token, body: deviceBody });
    const bad = await api(cloud, "POST", buildCloudPath(CLOUD_ROUTES.deviceAlexaProvisionIntents, { deviceId: "pc" }), {
      token,
      body: { ...intentBody(), normalizedMac: "nope" },
    });
    expect(bad.status).toBe(400);
  });
});

describe("finalize", () => {
  it("issues a certificate signed by the mock CA with the CSR subject", async () => {
    const token = await login(cloud, "demo@remoterelay.test", "demo-password");
    const result = await provisionDevice(cloud, token, "pc-1");

    expect(result.deviceId).toBe("pc-1");
    expect(result.certificate.certificateArn).toMatch(/^arn:mock:iot:local:cert\//);
    expect(result.mqtt).toMatchObject({
      endpoint: cloud.mqttUrl,
      clientId: "rr-pc-1",
      username: "rr-pc-1",
      topics: {
        command: "rr/v1/devices/rr-thing-pc-1/command",
        ack: "rr/v1/devices/rr-thing-pc-1/ack",
        telemetry: "rr/v1/devices/rr-thing-pc-1/telemetry",
      },
    });
    expect(result.mqtt.password).toBeTruthy();
    expect(result.iotCore.thingName).toBe("rr-thing-pc-1");

    const ca = forge.pki.certificateFromPem(result.certificate.caPem ?? "");
    const cert = forge.pki.certificateFromPem(result.certificate.certificatePem);
    expect(ca.verify(cert)).toBe(true);
    expect(cert.subject.getField("CN").value).toBe("RemoteRelay pc-1");
    expect(cert.subject.getField("O").value).toBe("RemoteRelay");
    expect(cert.issuer.getField("CN").value).toBe("RemoteRelay Mock CA");
    expect(cert.validity.notAfter.getTime() - cert.validity.notBefore.getTime()).toBeGreaterThan(364 * 86_400_000);
    expect(result.certificate.caPem).toBe(cloud.caPem);

    const integration = await api(cloud, "GET", buildCloudPath(CLOUD_ROUTES.deviceAlexaIntegration, { deviceId: "pc-1" }), { token });
    expect(integration.body).toMatchObject({
      provisioned: true,
      iotCore: { thingName: "rr-thing-pc-1", certificateId: result.iotCore.certificateId },
      mqtt: { endpoint: cloud.mqttUrl },
    });
  });

  it("rejects a wrong nonce, a garbage CSR and an unknown intent", async () => {
    const token = await login(cloud, "demo@remoterelay.test", "demo-password");
    await api(cloud, "PUT", buildCloudPath(CLOUD_ROUTES.device, { deviceId: "pc-2" }), { token, body: deviceBody });
    const intent = await api(cloud, "POST", buildCloudPath(CLOUD_ROUTES.deviceAlexaProvisionIntents, { deviceId: "pc-2" }), {
      token,
      body: intentBody(),
    });
    const intentId = field<string>(intent.body, "intentId");
    const nonce = field<string>(intent.body, "nonce");
    const finalizePath = buildCloudPath(CLOUD_ROUTES.deviceAlexaProvisionFinalize, { deviceId: "pc-2", intentId });
    const { csrPem } = makeCsr("RemoteRelay pc-2");
    const base = { csrPem, idempotencyKey: `fin-${randomUUID()}`, proofOfPossessionSignature: null };

    const wrongNonce = await api(cloud, "POST", finalizePath, { token, body: { ...base, nonce: "wrong" } });
    expect(wrongNonce.status).toBe(400);
    expect(field<string>(wrongNonce.body, "error")).toBe("invalid_nonce");

    const garbage = await api(cloud, "POST", finalizePath, {
      token,
      body: { ...base, nonce, csrPem: "-----BEGIN CERTIFICATE REQUEST-----\nAAAA\n-----END CERTIFICATE REQUEST-----" },
    });
    expect(garbage.status).toBe(400);
    expect(field<string>(garbage.body, "error")).toBe("invalid_csr");

    const unknown = await api(
      cloud,
      "POST",
      buildCloudPath(CLOUD_ROUTES.deviceAlexaProvisionFinalize, { deviceId: "pc-2", intentId: "intent-none" }),
      { token, body: { ...base, nonce } },
    );
    expect(unknown.status).toBe(404);

    // the intent is still usable afterwards
    const ok = await api(cloud, "POST", finalizePath, { token, body: { ...base, nonce } });
    expect(ok.status).toBe(200);
  });

  it("is idempotent for the same key and refuses a second finalize", async () => {
    const token = await login(cloud, "demo@remoterelay.test", "demo-password");
    await api(cloud, "PUT", buildCloudPath(CLOUD_ROUTES.device, { deviceId: "pc-3" }), { token, body: deviceBody });
    const intent = await api(cloud, "POST", buildCloudPath(CLOUD_ROUTES.deviceAlexaProvisionIntents, { deviceId: "pc-3" }), {
      token,
      body: intentBody(),
    });
    const path = buildCloudPath(CLOUD_ROUTES.deviceAlexaProvisionFinalize, {
      deviceId: "pc-3",
      intentId: field<string>(intent.body, "intentId"),
    });
    const body = {
      nonce: field<string>(intent.body, "nonce"),
      csrPem: makeCsr("RemoteRelay pc-3").csrPem,
      idempotencyKey: "fin-fixed-key",
      proofOfPossessionSignature: null,
    };
    const first = await api(cloud, "POST", path, { token, body });
    const replay = await api(cloud, "POST", path, { token, body });
    expect(replay.status).toBe(200);
    expect((replay.body as ProvisionFinalizeResponse).mqtt.password).toBe((first.body as ProvisionFinalizeResponse).mqtt.password);
    const other = await api(cloud, "POST", path, { token, body: { ...body, idempotencyKey: "fin-other-key" } });
    expect(other.status).toBe(409);
  });

  it("does not allow another account to finalize", async () => {
    const demo = await login(cloud, "demo@remoterelay.test", "demo-password");
    const ultimate = await login(cloud, "ultimate@remoterelay.test", "ultimate-password");
    await api(cloud, "PUT", buildCloudPath(CLOUD_ROUTES.device, { deviceId: "pc-4" }), { token: demo, body: deviceBody });
    const res = await api(cloud, "POST", buildCloudPath(CLOUD_ROUTES.deviceAlexaProvisionIntents, { deviceId: "pc-4" }), {
      token: ultimate,
      body: intentBody(),
    });
    expect(res.status).toBe(404);
  });

  it("keeps credentials across restarts when a data file is used", async () => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "rr-mock-"));
    try {
      const dataFile = join(dir, "state.json");
      await cloud.close();
      cloud = await startTestCloud({ dataFile });
      const token = await login(cloud, "demo@remoterelay.test", "demo-password");
      const first = await provisionDevice(cloud, token, "persist-pc");
      await cloud.close();

      cloud = await startTestCloud({ dataFile });
      const token2 = await login(cloud, "demo@remoterelay.test", "demo-password");
      const integration = await api(cloud, "GET", buildCloudPath(CLOUD_ROUTES.deviceAlexaIntegration, { deviceId: "persist-pc" }), {
        token: token2,
      });
      expect(integration.body).toMatchObject({ provisioned: true, iotCore: { certificateId: first.iotCore.certificateId } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
