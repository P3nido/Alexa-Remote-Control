import {
  CONFIG_LIMITS,
  type CustomSensor,
  type CustomSensorType,
  type DaemonEvent,
  type PredefinedSensorId,
  type SensorsConfig,
} from "@remoterelay/shared";

export type IssueCode = "TOO_MANY" | "MULTIPLE_DOORBELLS" | "COMMAND_REQUIRED" | "NAME_REQUIRED" | "POLL_TOO_LOW";

export const DOORBELL_ACTION_EXCLUDED = "system_default" as const;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Min poll interval: 2 s for a doorbell, 60 s for every other custom sensor. */
export function minCustomPollSeconds(type: CustomSensorType): number {
  return type === "doorbell" ? CONFIG_LIMITS.minDoorbellPollSeconds : CONFIG_LIMITS.minCustomSensorPollSeconds;
}

export function clampPollSeconds(raw: number, min: number): number {
  const value = Number.isFinite(raw) ? Math.trunc(raw) : min;
  return clamp(value, min, CONFIG_LIMITS.maxSensorPollSeconds);
}

type NonCameraSensorId = Exclude<PredefinedSensorId, "computer_screen" | "computer_webcam">;
export const POLLED_SENSOR_IDS: readonly NonCameraSensorId[] = [
  "meeting_presence",
  "cpu_usage_percent",
  "gpu_usage_percent",
  "ram_usage_percent",
  "disk_free_percent",
];

export function setPredefinedEnabled(sensors: SensorsConfig, id: PredefinedSensorId, enabled: boolean): SensorsConfig {
  return { ...sensors, predefined: { ...sensors.predefined, [id]: { ...sensors.predefined[id], enabled } } };
}

export function setPredefinedPollSeconds(sensors: SensorsConfig, id: PredefinedSensorId, seconds: number): SensorsConfig {
  const pollIntervalSeconds = clampPollSeconds(seconds, CONFIG_LIMITS.minPredefinedSensorPollSeconds);
  return { ...sensors, predefined: { ...sensors.predefined, [id]: { ...sensors.predefined[id], pollIntervalSeconds } } };
}

export function canAddCustomSensor(sensors: SensorsConfig): boolean {
  return sensors.custom.length < CONFIG_LIMITS.maxCustomSensors;
}

/** A doorbell type is allowed when no OTHER custom sensor is already a doorbell. */
export function canUseSensorType(custom: readonly CustomSensor[], type: CustomSensorType, selfId: string | null): boolean {
  return type !== "doorbell" || !custom.some((sensor) => sensor.sensorType === "doorbell" && sensor.id !== selfId);
}

export function nextCustomSensorId(custom: readonly CustomSensor[]): string {
  const used = new Set(custom.map((sensor) => sensor.id));
  let n = custom.length + 1;
  while (used.has(`custom-sensor-${n}`)) {
    n += 1;
  }
  return `custom-sensor-${n}`;
}

export function addCustomSensor(sensors: SensorsConfig, type: CustomSensorType = "binary"): SensorsConfig {
  if (!canAddCustomSensor(sensors) || !canUseSensorType(sensors.custom, type, null)) {
    return sensors;
  }
  const entry: CustomSensor = {
    id: nextCustomSensorId(sensors.custom),
    name: "",
    sensorType: type,
    command: "",
    pollIntervalSeconds: Math.max(CONFIG_LIMITS.defaultSensorPollSeconds, minCustomPollSeconds(type)),
    enabled: true,
  };
  return { ...sensors, custom: [...sensors.custom, entry] };
}

export function updateCustomSensor(sensors: SensorsConfig, id: string, patch: Partial<Omit<CustomSensor, "id">>): SensorsConfig {
  return {
    ...sensors,
    custom: sensors.custom.map((sensor) => {
      if (sensor.id !== id) {
        return sensor;
      }
      if (patch.sensorType !== undefined && !canUseSensorType(sensors.custom, patch.sensorType, id)) {
        return sensor;
      }
      const next: CustomSensor = { ...sensor, ...patch };
      return { ...next, pollIntervalSeconds: clampPollSeconds(next.pollIntervalSeconds, minCustomPollSeconds(next.sensorType)) };
    }),
  };
}

export function removeCustomSensor(sensors: SensorsConfig, id: string): SensorsConfig {
  return { ...sensors, custom: sensors.custom.filter((sensor) => sensor.id !== id) };
}

export interface SensorIssue {
  code: IssueCode;
  sensorId: string | null;
}

export function validateCustomSensors(custom: readonly CustomSensor[]): SensorIssue[] {
  const issues: SensorIssue[] = [];
  if (custom.length > CONFIG_LIMITS.maxCustomSensors) {
    issues.push({ code: "TOO_MANY", sensorId: null });
  }
  const doorbells = custom.filter((sensor) => sensor.sensorType === "doorbell");
  if (doorbells.length > 1) {
    issues.push({ code: "MULTIPLE_DOORBELLS", sensorId: null });
  }
  for (const sensor of custom) {
    if (sensor.name.trim() === "") {
      issues.push({ code: "NAME_REQUIRED", sensorId: sensor.id });
    }
    if (sensor.command.trim() === "") {
      issues.push({ code: "COMMAND_REQUIRED", sensorId: sensor.id });
    }
    if (sensor.pollIntervalSeconds < minCustomPollSeconds(sensor.sensorType)) {
      issues.push({ code: "POLL_TOO_LOW", sensorId: sensor.id });
    }
  }
  return issues;
}

/** Newest-first ALEXA_* daemon events, capped. */
export function selectAlexaEvents(events: readonly DaemonEvent[], limit: number): DaemonEvent[] {
  return events
    .filter((event) => event.type.startsWith("ALEXA_"))
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, limit);
}

export type BadgeTone = "neutral" | "success" | "warning" | "danger" | "info";

export function mqttTone(state: string): BadgeTone {
  if (state === "connected") {
    return "success";
  }
  if (state === "connecting" || state === "reconnecting") {
    return "warning";
  }
  if (state === "error") {
    return "danger";
  }
  return "neutral";
}

export function permissionTone(state: string): BadgeTone {
  if (state === "granted") {
    return "success";
  }
  if (state === "denied" || state === "restricted") {
    return "danger";
  }
  return "warning";
}
