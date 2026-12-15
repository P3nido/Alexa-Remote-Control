import {
  sanitizeMetaObject,
  sanitizeText,
  type DaemonEvent,
  type DaemonTelemetryEvent,
  type PowerStateInfo,
  type PowerStateTelemetry,
  type SensorEntry,
  type SensorSnapshotTelemetry,
} from "@remoterelay/shared";

export interface TelemetryCredentials {
  deviceId: string;
  thingName: string;
}

function identity(credentials: TelemetryCredentials | null): { deviceId: string | null; thingName: string | null } {
  return { deviceId: credentials?.deviceId ?? null, thingName: credentials?.thingName ?? null };
}

function resolveEmittedAt(value: string | undefined): string {
  if (value) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  return new Date().toISOString();
}

export function buildDaemonTelemetryEvent(input: {
  credentials: TelemetryCredentials | null;
  event: DaemonEvent;
}): DaemonTelemetryEvent {
  const { event } = input;
  return {
    schemaVersion: 1,
    kind: "daemon_event",
    ...identity(input.credentials),
    emittedAt: resolveEmittedAt(event.timestamp),
    event: {
      level: event.level,
      type: sanitizeText(event.type, 120),
      message: sanitizeText(event.message, 512),
      meta: sanitizeMetaObject(event.meta),
    },
  };
}

export function buildSensorSnapshotTelemetry(input: {
  credentials: TelemetryCredentials | null;
  sensors: readonly SensorEntry[];
  emittedAt?: string;
}): SensorSnapshotTelemetry {
  return {
    schemaVersion: 1,
    kind: "sensor_snapshot",
    ...identity(input.credentials),
    emittedAt: resolveEmittedAt(input.emittedAt),
    sensors: input.sensors.map((entry) => ({ ...entry })),
  };
}

export function buildPowerStateTelemetry(input: {
  credentials: TelemetryCredentials | null;
  powerState: PowerStateInfo;
  emittedAt?: string;
}): PowerStateTelemetry {
  return {
    schemaVersion: 1,
    kind: "power_state",
    ...identity(input.credentials),
    emittedAt: resolveEmittedAt(input.emittedAt),
    powerState: { ...input.powerState },
  };
}

/** Stable JSON of every field except lastUpdatedAt (keys sorted). */
export function computeSensorFingerprint(entry: SensorEntry): string {
  const { lastUpdatedAt: _ignored, ...rest } = entry;
  void _ignored;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(rest).sort()) {
    sorted[key] = (rest as Record<string, unknown>)[key];
  }
  return JSON.stringify(sorted);
}
