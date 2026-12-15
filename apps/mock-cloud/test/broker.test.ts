import mqtt, { type MqttClient } from "mqtt";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLOUD_ROUTES, buildCloudPath, type AlexaCommandAck, type ProvisionFinalizeResponse } from "@remoterelay/shared";
import type { MockCloudHandle } from "../src/index.js";
import { api, field, login, provisionDevice, sampleAck, startTestCloud } from "./helpers.js";

let cloud: MockCloudHandle;
let token: string;
const clients: MqttClient[] = [];

beforeEach(async () => {
  cloud = await startTestCloud();
  token = await login(cloud, "demo@remoterelay.test", "demo-password");
});
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.endAsync(true)));
  await cloud.close();
});

function connectAs(creds: ProvisionFinalizeResponse["mqtt"], overrides: { password?: string; clientId?: string } = {}): MqttClient {
  const client = mqtt.connect(creds.endpoint, {
    clientId: overrides.clientId ?? creds.clientId,
    username: creds.username ?? undefined,
    password: overrides.password ?? creds.password ?? undefined,
    reconnectPeriod: 0,
    connectTimeout: 5000,
    clean: true,
  });
  clients.push(client);
  return client;
}

function whenConnected(client: MqttClient): Promise<void> {
  return new Promise((resolve, reject) => {
    client.once("connect", () => resolve());
    client.once("error", reject);
    client.once("close", () => reject(new Error("closed before connect")));
  });
}

function subscribe(client: MqttClient, topic: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    client.subscribe(topic, { qos: 1 }, (error, granted) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(granted?.[0]?.qos);
    });
  });
}

function nextMessage(client: MqttClient, timeoutMs = 5000): Promise<{ topic: string; payload: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no message")), timeoutMs);
    client.once("message", (topic, payload) => {
      clearTimeout(timer);
      resolve({ topic, payload: payload.toString("utf8") });
    });
  });
}

function publish(client: MqttClient, topic: string, payload: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    client.publish(topic, typeof payload === "string" ? payload : JSON.stringify(payload), { qos: 1 }, (error) =>
      error ? reject(error) : resolve(),
    );
  });
}

describe("broker authentication", () => {
  it("refuses a wrong password, a wrong client id and unknown devices", async () => {
    const result = await provisionDevice(cloud, token, "pc-a");

    const wrongPassword = connectAs(result.mqtt, { password: "wrong" });
    await expect(whenConnected(wrongPassword)).rejects.toBeDefined();

    const wrongClient = connectAs(result.mqtt, { clientId: "rr-other" });
    await expect(whenConnected(wrongClient)).rejects.toBeDefined();

    const good = connectAs(result.mqtt);
    await expect(whenConnected(good)).resolves.toBeUndefined();
  });
});

describe("broker ACL", () => {
  it("lets a device subscribe to its own command topic only", async () => {
    const a = await provisionDevice(cloud, token, "pc-a");
    const b = await provisionDevice(cloud, token, "pc-b");
    const client = connectAs(a.mqtt);
    await whenConnected(client);

    expect(await subscribe(client, a.mqtt.topics.command)).toBe(1);
    // another device's command topic, wildcards and its own ack topic are all denied (granted qos 128)
    for (const topic of [b.mqtt.topics.command, "rr/v1/devices/+/command", "#", a.mqtt.topics.ack]) {
      const granted = await subscribe(client, topic).catch(() => 128);
      expect(granted, topic).toBe(128);
    }
  });

  it("does not deliver a foreign command to a device", async () => {
    const a = await provisionDevice(cloud, token, "pc-a");
    const b = await provisionDevice(cloud, token, "pc-b");
    const clientA = connectAs(a.mqtt);
    await whenConnected(clientA);
    await subscribe(clientA, a.mqtt.topics.command);
    await subscribe(clientA, b.mqtt.topics.command).catch(() => undefined);

    const received: string[] = [];
    clientA.on("message", (topic) => received.push(topic));
    await cloud.publishCommand("pc-b", { action: "power.turn_off" });
    const sent = await cloud.publishCommand("pc-a", { action: "power.turn_off" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(received).toEqual([sent.topic]);
  });

  it("closes the connection when a device publishes outside its own topics", async () => {
    const a = await provisionDevice(cloud, token, "pc-a");
    const b = await provisionDevice(cloud, token, "pc-b");
    const client = connectAs(a.mqtt);
    await whenConnected(client);
    const closed = new Promise<void>((resolve) => client.once("close", () => resolve()));
    publish(client, b.mqtt.topics.ack, sampleAck({ commandId: "x" })).catch(() => undefined);
    await closed;
    expect(cloud.listTelemetry("pc-b")).toEqual([]);
  });
});

describe("commands and acks", () => {
  it("delivers publishCommand to the subscribed device with generated id and sentAt", async () => {
    const creds = await provisionDevice(cloud, token, "pc-a");
    const client = connectAs(creds.mqtt);
    await whenConnected(client);
    await subscribe(client, creds.mqtt.topics.command);

    const incoming = nextMessage(client);
    const sent = await cloud.publishCommand("pc-a", { action: "remote.key", keyId: "home", correlationToken: "tok-1" });
    expect(sent.topic).toBe(creds.mqtt.topics.command);
    expect(sent.commandId).toMatch(/^cmd-/);

    const message = await incoming;
    expect(message.topic).toBe(creds.mqtt.topics.command);
    const wire = JSON.parse(message.payload) as Record<string, unknown>;
    expect(wire).toMatchObject({ commandId: sent.commandId, action: "remote.key", keyId: "home", correlationToken: "tok-1" });
    expect(typeof wire["sentAt"]).toBe("string");

    const explicit = await cloud.publishCommand("pc-a", { action: "power.turn_off", commandId: "my-cmd" });
    expect(explicit.commandId).toBe("my-cmd");
  });

  it("refuses to publish for unknown or unprovisioned devices", async () => {
    await expect(cloud.publishCommand("ghost", { action: "power.turn_off" })).rejects.toThrow(/Unknown device/);
    await api(cloud, "PUT", buildCloudPath(CLOUD_ROUTES.device, { deviceId: "bare" }), {
      token,
      body: { displayName: "Bare", platform: "linux", macAddresses: [] },
    });
    await expect(cloud.publishCommand("bare", { action: "power.turn_off" })).rejects.toThrow(/credentials/);
  });

  it("resolves waitForAck when the device acks and serves it over HTTP", async () => {
    const creds = await provisionDevice(cloud, token, "pc-a");
    const client = connectAs(creds.mqtt);
    await whenConnected(client);
    await subscribe(client, creds.mqtt.topics.command);

    const incoming = nextMessage(client);
    const sent = await cloud.publishCommand("pc-a", { action: "power.turn_off" });
    const waiting = cloud.waitForAck("pc-a", sent.commandId, 5000);
    await incoming;
    await publish(client, creds.mqtt.topics.ack, sampleAck({ commandId: sent.commandId, deviceId: "pc-a", thingName: creds.iotCore.thingName }));

    const ack = await waiting;
    expect(ack).toMatchObject({ commandId: sent.commandId, status: "SUCCEEDED" });

    const listed = await api(cloud, "GET", `${buildCloudPath(CLOUD_ROUTES.devListAcks, { deviceId: "pc-a" })}?commandId=${sent.commandId}`, { token });
    const acks = field<AlexaCommandAck[]>(listed.body, "acks");
    expect(acks).toHaveLength(1);
    expect(acks[0]?.commandId).toBe(sent.commandId);
    // already recorded acks resolve immediately; unknown ones time out
    await expect(cloud.waitForAck("pc-a", sent.commandId, 50)).resolves.toMatchObject({ commandId: sent.commandId });
    await expect(cloud.waitForAck("pc-a", "never", 50)).rejects.toThrow(/Timed out/);
  });

  it("publishes via the HTTP dev route and restricts it to the device owner", async () => {
    const creds = await provisionDevice(cloud, token, "pc-a");
    const client = connectAs(creds.mqtt);
    await whenConnected(client);
    await subscribe(client, creds.mqtt.topics.command);
    const incoming = nextMessage(client);
    const res = await api(cloud, "POST", buildCloudPath(CLOUD_ROUTES.devPublishCommand, { deviceId: "pc-a" }), {
      token,
      body: { action: "source.select", sourceId: 2 },
    });
    expect(res.status).toBe(200);
    expect(JSON.parse((await incoming).payload)).toMatchObject({ action: "source.select", sourceId: 2, commandId: field<string>(res.body, "commandId") });

    const other = await login(cloud, "free@remoterelay.test", "free-password");
    const denied = await api(cloud, "POST", buildCloudPath(CLOUD_ROUTES.devPublishCommand, { deviceId: "pc-a" }), {
      token: other,
      body: { action: "power.turn_off" },
    });
    expect(denied.status).toBe(404);
    const invalid = await api(cloud, "POST", buildCloudPath(CLOUD_ROUTES.devPublishCommand, { deviceId: "pc-a" }), {
      token,
      body: { nothing: true },
    });
    expect(invalid.status).toBe(400);
  });

  it("records valid telemetry and keeps invalid acks/telemetry in the rejected list", async () => {
    const creds = await provisionDevice(cloud, token, "pc-a");
    const client = connectAs(creds.mqtt);
    await whenConnected(client);
    const emittedAt = new Date().toISOString();

    await publish(client, creds.mqtt.topics.telemetry ?? "", {
      schemaVersion: 1,
      kind: "power_state",
      deviceId: "pc-a",
      thingName: creds.iotCore.thingName,
      emittedAt,
      powerState: { state: "on", updatedAt: emittedAt, reason: null },
    });
    await publish(client, creds.mqtt.topics.telemetry ?? "", { kind: "nonsense" });
    await publish(client, creds.mqtt.topics.ack, "{not json");
    await publish(client, creds.mqtt.topics.ack, { kind: "command_ack" });

    const deadline = Date.now() + 3000;
    while (cloud.listRejected("pc-a").length < 3 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(cloud.listTelemetry("pc-a")).toHaveLength(1);
    expect(cloud.listTelemetry("pc-a")[0]).toMatchObject({ kind: "power_state", powerState: { state: "on" } });
    const rejected = cloud.listRejected("pc-a");
    expect(rejected.map((r) => r.kind)).toEqual(["telemetry", "ack", "ack"]);

    const viaHttp = await api(cloud, "GET", "/v1/dev/devices/pc-a/telemetry", { token });
    expect(field<unknown[]>(viaHttp.body, "telemetry")).toHaveLength(1);
  });

  it("disconnects a device when it is deleted", async () => {
    const creds = await provisionDevice(cloud, token, "pc-a");
    const client = connectAs(creds.mqtt);
    await whenConnected(client);
    const closed = new Promise<void>((resolve) => client.once("close", () => resolve()));
    await api(cloud, "DELETE", buildCloudPath(CLOUD_ROUTES.device, { deviceId: "pc-a" }), { token });
    await closed;
  });
});
