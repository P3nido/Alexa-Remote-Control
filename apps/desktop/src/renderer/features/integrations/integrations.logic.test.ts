import { describe, expect, it } from "vitest";
import { createDefaultDesktopConfig } from "@remoterelay/core/policy";
import type { DaemonEvent, SensorsConfig } from "@remoterelay/shared";
import {
  addCustomSensor,
  canAddCustomSensor,
  canUseSensorType,
  clampPollSeconds,
  selectAlexaEvents,
  setPredefinedEnabled,
  setPredefinedPollSeconds,
  updateCustomSensor,
  validateCustomSensors,
} from "./integrations.logic.js";
import { startPoller, type PollerTimers } from "./poller.js";

const baseSensors = (): SensorsConfig => createDefaultDesktopConfig().sensors;

describe("predefined sensors", () => {
  it("toggles and clamps the poll interval to at least 60 s", () => {
    let sensors = setPredefinedEnabled(baseSensors(), "cpu_usage_percent", true);
    expect(sensors.predefined.cpu_usage_percent.enabled).toBe(true);
    sensors = setPredefinedPollSeconds(sensors, "cpu_usage_percent", 5);
    expect(sensors.predefined.cpu_usage_percent.pollIntervalSeconds).toBe(60);
    sensors = setPredefinedPollSeconds(sensors, "cpu_usage_percent", 999_999);
    expect(sensors.predefined.cpu_usage_percent.pollIntervalSeconds).toBe(86_400);
    expect(clampPollSeconds(Number.NaN, 60)).toBe(60);
  });
});

describe("custom sensors", () => {
  it("allows at most 5", () => {
    let sensors = baseSensors();
    for (let index = 0; index < 7; index += 1) {
      sensors = addCustomSensor(sensors, "binary");
    }
    expect(sensors.custom).toHaveLength(5);
    expect(canAddCustomSensor(sensors)).toBe(false);
    expect(new Set(sensors.custom.map((sensor) => sensor.id)).size).toBe(5);
  });

  it("enforces a single doorbell", () => {
    let sensors = addCustomSensor(baseSensors(), "doorbell");
    expect(sensors.custom[0]?.pollIntervalSeconds).toBe(60);
    sensors = addCustomSensor(sensors, "doorbell");
    expect(sensors.custom).toHaveLength(1);
    sensors = addCustomSensor(sensors, "binary");
    const second = sensors.custom[1];
    expect(second).toBeDefined();
    expect(canUseSensorType(sensors.custom, "doorbell", second?.id ?? null)).toBe(false);
    expect(canUseSensorType(sensors.custom, "doorbell", sensors.custom[0]?.id ?? null)).toBe(true);
    const attempted = updateCustomSensor(sensors, second?.id ?? "", { sensorType: "doorbell" });
    expect(attempted.custom[1]?.sensorType).toBe("binary");
    expect(validateCustomSensors([...sensors.custom, { ...sensors.custom[0]!, id: "x" }]).map((issue) => issue.code)).toContain("MULTIPLE_DOORBELLS");
  });

  it("applies min poll: 2 s for doorbell, 60 s otherwise", () => {
    let sensors = addCustomSensor(baseSensors(), "doorbell");
    const id = sensors.custom[0]?.id ?? "";
    sensors = updateCustomSensor(sensors, id, { pollIntervalSeconds: 1 });
    expect(sensors.custom[0]?.pollIntervalSeconds).toBe(2);
    sensors = updateCustomSensor(sensors, id, { sensorType: "number", pollIntervalSeconds: 5 });
    expect(sensors.custom[0]?.pollIntervalSeconds).toBe(60);
  });

  it("reports missing name/command", () => {
    const sensors = addCustomSensor(baseSensors(), "number");
    expect(validateCustomSensors(sensors.custom).map((issue) => issue.code).sort()).toEqual(["COMMAND_REQUIRED", "NAME_REQUIRED"]);
  });
});

describe("alexa events", () => {
  it("keeps only ALEXA_* newest first", () => {
    const event = (id: string, type: string, timestamp: string): DaemonEvent => ({ id, type, timestamp, level: "info", message: "", meta: {} });
    const result = selectAlexaEvents(
      [event("1", "ALEXA_MQTT_READY", "2026-01-01T00:00:01Z"), event("2", "POWER_ACTION_DRY_RUN", "2026-01-01T00:00:02Z"), event("3", "ALEXA_MQTT_COMMAND_RESULT", "2026-01-01T00:00:03Z")],
      10,
    );
    expect(result.map((entry) => entry.id)).toEqual(["3", "1"]);
    expect(selectAlexaEvents(result, 1)).toHaveLength(1);
  });
});

describe("poller", () => {
  it("fetches immediately, then on each tick, skips while hidden, and stops", async () => {
    const holder: { tick: (() => void) | null } = { tick: null };
    let cleared = false;
    const timers: PollerTimers = {
      setInterval: (handler) => {
        holder.tick = handler;
        return 1;
      },
      clearInterval: () => {
        cleared = true;
      },
    };
    let visible = true;
    let calls = 0;
    const seen: number[] = [];
    const stop = startPoller({
      fetch: async () => ++calls,
      onValue: (value) => seen.push(value),
      intervalMs: 5000,
      isVisible: () => visible,
      timers,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(seen).toEqual([1]);
    holder.tick?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen).toEqual([1, 2]);
    visible = false;
    holder.tick?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen).toEqual([1, 2]);
    stop();
    expect(cleared).toBe(true);
  });
});
