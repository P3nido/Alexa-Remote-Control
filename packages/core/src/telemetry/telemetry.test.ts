import { describe, expect, it } from "vitest";
import {
  DaemonTelemetryEventSchema,
  PowerStateTelemetrySchema,
  SensorSnapshotTelemetrySchema,
  type DaemonEvent,
  type SensorEntry,
  type TelemetryMessage,
} from "@remoterelay/shared";
import {
  buildDaemonTelemetryEvent,
  buildPowerStateTelemetry,
  buildSensorSnapshotTelemetry,
  computeSensorFingerprint,
  TelemetryPublisher,
} from "./index.js";

const creds = { deviceId: "d1", thingName: "t1" };
const sensor = (value: number, at = "2026-01-01T00:00:00.000Z", id = "cpu"): SensorEntry => ({
  sensorId: id,
  sensorType: "number",
  source: "predefined",
  available: true,
  value,
  unit: "%",
  lastUpdatedAt: at,
});

describe("builders", () => {
  it("builds a schema-valid daemon event with sanitized meta and capped text", () => {
    const event: DaemonEvent = {
      id: "e1",
      timestamp: "2026-01-01T00:00:00.000Z",
      level: "info",
      type: "T".repeat(300),
      message: "m".repeat(2000),
      meta: { a: "x".repeat(5000), nested: { b: { c: { d: { e: 1 } } } } },
    };
    const msg = buildDaemonTelemetryEvent({ credentials: creds, event });
    expect(DaemonTelemetryEventSchema.safeParse(msg).success).toBe(true);
    expect(msg.event.type.length).toBe(120);
    expect(msg.event.message.length).toBe(512);
    expect(String(msg.event.meta["a"]).length).toBeLessThanOrEqual(1024);
    expect(msg.deviceId).toBe("d1");
  });

  it("handles null credentials", () => {
    const msg = buildPowerStateTelemetry({
      credentials: null,
      powerState: { state: "off", updatedAt: null, reason: "x" },
    });
    expect(PowerStateTelemetrySchema.safeParse(msg).success).toBe(true);
    expect(msg.deviceId).toBeNull();
  });

  it("builds a sensor snapshot", () => {
    const msg = buildSensorSnapshotTelemetry({ credentials: creds, sensors: [sensor(1)], emittedAt: "2026-02-01T00:00:00Z" });
    expect(SensorSnapshotTelemetrySchema.safeParse(msg).success).toBe(true);
    expect(msg.emittedAt).toBe("2026-02-01T00:00:00.000Z");
  });

  it("fingerprint ignores lastUpdatedAt only", () => {
    expect(computeSensorFingerprint(sensor(1, "a"))).toBe(computeSensorFingerprint(sensor(1, "b")));
    expect(computeSensorFingerprint(sensor(1))).not.toBe(computeSensorFingerprint(sensor(2)));
  });
});

describe("TelemetryPublisher", () => {
  function make(fail = false): { pub: TelemetryPublisher; sent: TelemetryMessage[] } {
    const sent: TelemetryMessage[] = [];
    const pub = new TelemetryPublisher({
      publish: async (m) => {
        if (fail) {
          throw new Error("down");
        }
        sent.push(m);
      },
      credentials: () => creds,
    });
    return { pub, sent };
  }

  it("dedups unchanged sensors and sends only changed", async () => {
    const { pub, sent } = make();
    expect(await pub.publishSensors([sensor(1), sensor(5, "t", "ram")])).toBe(2);
    expect(await pub.publishSensors([sensor(1, "later"), sensor(5, "later", "ram")])).toBe(0);
    expect(await pub.publishSensors([sensor(2, "later"), sensor(5, "later", "ram")])).toBe(1);
    expect(sent).toHaveLength(2);
    pub.resetDedup();
    expect(await pub.publishSensors([sensor(2)])).toBe(1);
  });

  it("dedups identical power states", async () => {
    const { pub, sent } = make();
    const info = { state: "off" as const, updatedAt: null, reason: "r" };
    expect(await pub.publishPowerState(info)).toBe(true);
    expect(await pub.publishPowerState({ ...info, updatedAt: "x" })).toBe(false);
    expect(await pub.publishPowerState({ ...info, reason: "other" })).toBe(true);
    pub.resetDedup();
    expect(await pub.publishPowerState(info)).toBe(true);
    expect(sent).toHaveLength(3);
  });

  it("returns false/0 and does not dedupe when publish fails", async () => {
    const { pub } = make(true);
    const event: DaemonEvent = { id: "1", timestamp: "2026-01-01T00:00:00.000Z", level: "warn", type: "X", message: "m", meta: {} };
    expect(await pub.publishEvent(event)).toBe(false);
    expect(await pub.publishSensors([sensor(1)])).toBe(0);
    expect(await pub.publishPowerState({ state: "on", updatedAt: null, reason: null })).toBe(false);
  });
});
