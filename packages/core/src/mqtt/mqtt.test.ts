import { EventEmitter } from "node:events";
import type { IClientOptions, MqttClient } from "mqtt";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AlexaDeviceCredentialsSchema, type AlexaDeviceCredentials } from "@remoterelay/shared";
import { buildMqttClientOptions } from "./client-options.js";
import { resolveMqttRuntimeConfig, type MqttRuntimeConfig } from "./config.js";
import { MqttRuntime } from "./runtime.js";

function makeCredentials(overrides: Partial<AlexaDeviceCredentials> = {}): AlexaDeviceCredentials {
  return AlexaDeviceCredentialsSchema.parse({
    schemaVersion: 1,
    deviceId: "dev-1",
    thingName: "rr-thing-dev-1",
    certificateId: "cert-1",
    certificateArn: null,
    policyName: "policy",
    certificatePem: "CERT",
    privateKeyPem: "KEY",
    caPem: "CA",
    endpoint: "mqtt://127.0.0.1:1884",
    clientId: "rr-dev-1",
    username: "rr-dev-1",
    password: "secret",
    topics: { command: "rr/v1/devices/t/command", ack: "rr/v1/devices/t/ack", telemetry: "rr/v1/devices/t/telemetry" },
    attachedAt: null,
    lastProvisionedAt: null,
    ...overrides,
  });
}

class FakeClient extends EventEmitter {
  subscribeCalls: Array<{ topic: string; qos: number | undefined }> = [];
  publishCalls: Array<{ topic: string; payload: string }> = [];
  ended = 0;
  autoAckSubscribe = true;
  autoAckPublish = true;

  subscribe(topic: string, opts: { qos?: number }, cb: (err: Error | null) => void): this {
    this.subscribeCalls.push({ topic, qos: opts.qos });
    if (this.autoAckSubscribe) {
      cb(null);
    }
    return this;
  }
  publish(topic: string, payload: string, _opts: unknown, cb: (err?: Error) => void): this {
    this.publishCalls.push({ topic, payload });
    if (this.autoAckPublish) {
      cb();
    }
    return this;
  }
  end(_force: boolean, _opts: unknown, cb: () => void): this {
    this.ended += 1;
    cb();
    return this;
  }
}

const config: MqttRuntimeConfig = { keepaliveSeconds: 60, reconnectPeriodMs: 1000, publishTimeoutMs: 100, readyTimeoutMs: 200 };

function setup(creds = makeCredentials()): { runtime: MqttRuntime; client: FakeClient; urls: string[] } {
  const client = new FakeClient();
  const urls: string[] = [];
  const runtime = new MqttRuntime({
    credentials: creds,
    config,
    connect: (url: string, _options: IClientOptions) => {
      urls.push(url);
      return client as unknown as MqttClient;
    },
  });
  return { runtime, client, urls };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("resolveMqttRuntimeConfig", () => {
  it("returns defaults", () => {
    expect(resolveMqttRuntimeConfig({})).toEqual({
      keepaliveSeconds: 60,
      reconnectPeriodMs: 5000,
      publishTimeoutMs: 500,
      readyTimeoutMs: 15000,
    });
  });
  it("clamps and ignores garbage", () => {
    const cfg = resolveMqttRuntimeConfig({
      REMOTERELAY_ALEXA_MQTT_KEEPALIVE_SECONDS: "5",
      REMOTERELAY_ALEXA_MQTT_RECONNECT_PERIOD_MS: "999999",
      REMOTERELAY_ALEXA_MQTT_PUBLISH_TIMEOUT_MS: "abc",
    });
    expect(cfg.keepaliveSeconds).toBe(30);
    expect(cfg.reconnectPeriodMs).toBe(60000);
    expect(cfg.publishTimeoutMs).toBe(500);
    expect(resolveMqttRuntimeConfig({ REMOTERELAY_ALEXA_MQTT_PUBLISH_TIMEOUT_MS: "10" }).publishTimeoutMs).toBe(100);
  });
});

describe("buildMqttClientOptions", () => {
  it("refuses plaintext transports to a non-loopback broker", () => {
    expect(() => buildMqttClientOptions(makeCredentials({ endpoint: "mqtt://broker.example.test:1883" }), config)).toThrow(
      /INSECURE_MQTT_ENDPOINT/,
    );
    expect(buildMqttClientOptions(makeCredentials({ endpoint: "mqtt://localhost:1884" }), config).url).toBe("mqtt://localhost:1884");
  });
  it("uses username/password for mqtt://", () => {
    const { url, options } = buildMqttClientOptions(makeCredentials(), config);
    expect(url).toBe("mqtt://127.0.0.1:1884");
    expect(options).toMatchObject({
      clientId: "rr-dev-1",
      clean: true,
      keepalive: 60,
      reconnectPeriod: 1000,
      queueQoSZero: true,
      username: "rr-dev-1",
      password: "secret",
    });
    expect(options.key).toBeUndefined();
  });
  it("uses mTLS material for mqtts://", () => {
    const { options } = buildMqttClientOptions(
      makeCredentials({ endpoint: "mqtts://broker.local:8883", username: null, password: null }),
      config,
    );
    expect(options).toMatchObject({ key: "KEY", cert: "CERT", ca: "CA", rejectUnauthorized: true });
    expect(options.username).toBeUndefined();
  });
});

describe("MqttRuntime", () => {
  it("start resolves after subscribe and emits state transitions", async () => {
    const { runtime, client, urls } = setup();
    const states: string[] = [];
    runtime.on("state", (s) => states.push(s.state));
    const started = runtime.start();
    expect(runtime.state).toBe("connecting");
    client.emit("connect");
    await started;
    expect(urls).toEqual(["mqtt://127.0.0.1:1884"]);
    expect(client.subscribeCalls).toEqual([{ topic: "rr/v1/devices/t/command", qos: 1 }]);
    expect(runtime.state).toBe("connected");
    expect(runtime.lastConnectedAt).not.toBeNull();
    client.emit("offline");
    client.emit("reconnect");
    client.emit("error", new Error("boom"));
    expect(runtime.lastError).toBe("boom");
    expect(states).toEqual(["connecting", "connected", "offline", "reconnecting", "error"]);
    await runtime.stop();
  });

  it("rejects when not ready before readyTimeoutMs", async () => {
    vi.useFakeTimers();
    const { runtime, client } = setup();
    const started = runtime.start();
    const assertion = expect(started).rejects.toThrow("MQTT_READY_TIMEOUT");
    await vi.advanceTimersByTimeAsync(250);
    await assertion;
    expect(client.ended).toBe(1);
    expect(runtime.state).toBe("error");
  });

  it("emits only command-topic messages as Uint8Array", async () => {
    const { runtime, client } = setup();
    const received: Array<{ topic: string; payload: Uint8Array }> = [];
    runtime.on("message", (m) => received.push(m));
    const started = runtime.start();
    client.emit("connect");
    await started;
    client.emit("message", "other/topic", Buffer.from("x"));
    client.emit("message", "rr/v1/devices/t/command", Buffer.from("{\"a\":1}"));
    expect(received).toHaveLength(1);
    expect(received[0]?.payload).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(received[0]?.payload)).toBe("{\"a\":1}");
    await runtime.stop();
  });

  it("publishJson rejects when not connected", async () => {
    const { runtime } = setup();
    await expect(runtime.publishJson("t", { a: 1 })).rejects.toThrow("MQTT_NOT_CONNECTED");
  });

  it("publishJson publishes QoS1 JSON and times out", async () => {
    vi.useFakeTimers();
    const { runtime, client } = setup();
    const started = runtime.start();
    client.emit("connect");
    await started;
    await runtime.publishJson("rr/v1/devices/t/ack", { ok: true });
    expect(client.publishCalls).toEqual([{ topic: "rr/v1/devices/t/ack", payload: "{\"ok\":true}" }]);
    client.autoAckPublish = false;
    const pending = expect(runtime.publishJson("x", {})).rejects.toThrow("MQTT_PUBLISH_TIMEOUT");
    await vi.advanceTimersByTimeAsync(150);
    await pending;
  });

  it("rejects start when subscribe fails", async () => {
    const { runtime, client } = setup();
    client.subscribe = (_t, _o, cb) => {
      cb(new Error("denied"));
      return client as unknown as FakeClient;
    };
    const started = runtime.start();
    client.emit("connect");
    await expect(started).rejects.toThrow("denied");
    expect(runtime.state).toBe("error");
  });

  it("stop is idempotent", async () => {
    const { runtime, client } = setup();
    const started = runtime.start();
    client.emit("connect");
    await started;
    await runtime.stop();
    await runtime.stop();
    expect(client.ended).toBe(1);
    expect(runtime.state).toBe("idle");
  });
});
