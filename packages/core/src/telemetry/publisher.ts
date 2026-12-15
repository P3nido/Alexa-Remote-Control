import type { Clock, DaemonEvent, Logger, PowerStateInfo, SensorEntry, TelemetryMessage } from "@remoterelay/shared";
import { errorMessage, silentLogger, systemClock } from "../util/index.js";
import {
  buildDaemonTelemetryEvent,
  buildPowerStateTelemetry,
  buildSensorSnapshotTelemetry,
  computeSensorFingerprint,
  type TelemetryCredentials,
} from "./builders.js";

export interface TelemetryPublisherOptions {
  publish: (message: TelemetryMessage) => Promise<void>;
  credentials: () => TelemetryCredentials | null;
  clock?: Clock;
  logger?: Logger;
}

export class TelemetryPublisher {
  private readonly publish: (message: TelemetryMessage) => Promise<void>;
  private readonly credentials: () => TelemetryCredentials | null;
  private readonly clock: Clock;
  private readonly logger: Logger;
  private readonly sensorFingerprints = new Map<string, string>();
  private lastPowerKey: string | null = null;

  constructor(options: TelemetryPublisherOptions) {
    this.publish = options.publish;
    this.credentials = options.credentials;
    this.clock = options.clock ?? systemClock;
    this.logger = options.logger ?? silentLogger;
  }

  async publishEvent(event: DaemonEvent): Promise<boolean> {
    return this.send(buildDaemonTelemetryEvent({ credentials: this.credentials(), event }));
  }

  async publishSensors(entries: readonly SensorEntry[]): Promise<number> {
    const changed = entries.filter(
      (entry) => this.sensorFingerprints.get(entry.sensorId) !== computeSensorFingerprint(entry),
    );
    if (changed.length === 0) {
      return 0;
    }
    const sent = await this.send(
      buildSensorSnapshotTelemetry({
        credentials: this.credentials(),
        sensors: changed,
        emittedAt: this.clock.now().toISOString(),
      }),
    );
    if (!sent) {
      return 0;
    }
    for (const entry of changed) {
      this.sensorFingerprints.set(entry.sensorId, computeSensorFingerprint(entry));
    }
    return changed.length;
  }

  async publishPowerState(info: PowerStateInfo): Promise<boolean> {
    const key = `${info.state}|${info.reason ?? ""}`;
    if (key === this.lastPowerKey) {
      return false;
    }
    const sent = await this.send(
      buildPowerStateTelemetry({
        credentials: this.credentials(),
        powerState: info,
        emittedAt: this.clock.now().toISOString(),
      }),
    );
    if (sent) {
      this.lastPowerKey = key;
    }
    return sent;
  }

  resetDedup(): void {
    this.sensorFingerprints.clear();
    this.lastPowerKey = null;
  }

  private async send(message: TelemetryMessage): Promise<boolean> {
    try {
      await this.publish(message);
      return true;
    } catch (error) {
      this.logger.warn("telemetry publish failed", { kind: message.kind, message: errorMessage(error) });
      return false;
    }
  }
}
