import os from "node:os";
import path from "node:path";
import { promises as fsp } from "node:fs";
import type {
  Clock,
  DesktopConfig,
  MeetingPresenceProvider,
  ProcessRunner,
  SensorEntry,
  SensorProvider,
} from "@remoterelay/shared";
import { systemClock } from "../util/index.js";
import { parseCustomSensorOutput } from "./parse.js";

interface SystemFunctions {
  cpus: () => os.CpuInfo[];
  totalmem: () => number;
  freemem: () => number;
  statfs: (target: string) => Promise<{ bavail: number; blocks: number }>;
}

interface CpuSample {
  idle: number;
  total: number;
}

const CUSTOM_SENSOR_TIMEOUT_MS = 10_000;
const FIRST_SAMPLE_GAP_MS = 100;

function sampleCpu(cpus: readonly os.CpuInfo[]): CpuSample {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const times = cpu.times;
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

export class SystemSensorProvider implements SensorProvider {
  private readonly runner: ProcessRunner;
  private readonly meeting: MeetingPresenceProvider | undefined;
  private readonly clock: Clock;
  private readonly system: SystemFunctions;
  private readonly runCustomCommands: boolean;
  private previousCpu: CpuSample | null = null;

  constructor(options: {
    runner: ProcessRunner;
    meeting?: MeetingPresenceProvider;
    clock?: Clock;
    system?: Partial<SystemFunctions>;
    /**
     * false = custom sensor shell commands are not executed (reported unavailable). A privileged
     * service must not run shell commands that arrive in config from a less-privileged peer.
     */
    runCustomCommands?: boolean;
  }) {
    this.runner = options.runner;
    this.runCustomCommands = options.runCustomCommands ?? true;
    this.meeting = options.meeting;
    this.clock = options.clock ?? systemClock;
    this.system = {
      cpus: options.system?.cpus ?? (() => os.cpus()),
      totalmem: options.system?.totalmem ?? (() => os.totalmem()),
      freemem: options.system?.freemem ?? (() => os.freemem()),
      statfs:
        options.system?.statfs ??
        (async (target: string) => {
          const stats = await fsp.statfs(target);
          return { bavail: Number(stats.bavail), blocks: Number(stats.blocks) };
        }),
    };
  }

  async readAll(config: DesktopConfig): Promise<SensorEntry[]> {
    const now = this.clock.now().toISOString();
    const predefined = config.sensors.predefined;
    const entries: SensorEntry[] = [];

    if (predefined.meeting_presence.enabled) {
      entries.push(await this.readMeeting(predefined.meeting_presence.shareTitle === true, now));
    }
    if (predefined.cpu_usage_percent.enabled) {
      entries.push(await this.numberEntry("cpu_usage_percent", now, () => this.readCpuPercent()));
    }
    if (predefined.gpu_usage_percent.enabled) {
      entries.push({
        sensorId: "gpu_usage_percent",
        sensorType: "number",
        source: "predefined",
        available: false,
        value: null,
        unit: "%",
        lastUpdatedAt: now,
      });
    }
    if (predefined.ram_usage_percent.enabled) {
      entries.push(await this.numberEntry("ram_usage_percent", now, () => this.readRamPercent()));
    }
    if (predefined.disk_free_percent.enabled) {
      entries.push(await this.numberEntry("disk_free_percent", now, () => this.readDiskFreePercent()));
    }
    if (predefined.computer_screen.enabled) {
      entries.push(this.cameraEntry("computer_screen", predefined.computer_screen.captureEnabled, now));
    }
    if (predefined.computer_webcam.enabled) {
      entries.push(this.cameraEntry("computer_webcam", predefined.computer_webcam.captureEnabled, now));
    }
    for (const sensor of config.sensors.custom) {
      if (!sensor.enabled) {
        continue;
      }
      let value: number | boolean | null = null;
      if (this.runCustomCommands) {
        const result = await this.runner.run(sensor.command, [], {
          shell: true,
          timeoutMs: CUSTOM_SENSOR_TIMEOUT_MS,
          windowsHide: true,
        });
        value = result.status === "completed" ? parseCustomSensorOutput(sensor.sensorType, result.stdout) : null;
      }
      entries.push({
        sensorId: sensor.id,
        sensorType: sensor.sensorType === "doorbell" ? "doorbell" : sensor.sensorType,
        source: "custom",
        available: value !== null,
        value,
        lastUpdatedAt: now,
      });
    }
    return entries;
  }

  private async readMeeting(shareTitle: boolean, now: string): Promise<SensorEntry> {
    const base = { sensorId: "meeting_presence", sensorType: "binary", source: "predefined" } as const;
    if (!this.meeting) {
      return { ...base, available: false, value: null, lastUpdatedAt: now };
    }
    try {
      const presence = await this.meeting.get();
      const value = presence.available ? presence.inMeeting : null;
      const entry: SensorEntry = { ...base, available: value !== null, value, lastUpdatedAt: now };
      if (shareTitle && presence.meetingName) {
        entry.meetingTitle = presence.meetingName;
      }
      return entry;
    } catch {
      return { ...base, available: false, value: null, lastUpdatedAt: now };
    }
  }

  private async numberEntry(
    sensorId: string,
    now: string,
    read: () => Promise<number | null>,
  ): Promise<SensorEntry> {
    let value: number | null = null;
    try {
      value = await read();
    } catch {
      value = null;
    }
    return {
      sensorId,
      sensorType: "number",
      source: "predefined",
      available: value !== null,
      value,
      unit: "%",
      lastUpdatedAt: now,
    };
  }

  private cameraEntry(sensorId: string, captureEnabled: boolean, now: string): SensorEntry {
    return {
      sensorId,
      sensorType: "camera",
      source: "predefined",
      available: true,
      value: captureEnabled,
      lastUpdatedAt: now,
    };
  }

  private async readCpuPercent(): Promise<number | null> {
    let previous = this.previousCpu;
    if (previous === null) {
      previous = sampleCpu(this.system.cpus());
      await new Promise<void>((resolve) => setTimeout(resolve, FIRST_SAMPLE_GAP_MS));
    }
    const current = sampleCpu(this.system.cpus());
    this.previousCpu = current;
    const totalDelta = current.total - previous.total;
    if (totalDelta <= 0) {
      return null;
    }
    const idleDelta = current.idle - previous.idle;
    return round1(clampPercent((1 - idleDelta / totalDelta) * 100));
  }

  private async readRamPercent(): Promise<number | null> {
    const total = this.system.totalmem();
    if (total <= 0) {
      return null;
    }
    return round1(clampPercent(((total - this.system.freemem()) / total) * 100));
  }

  private async readDiskFreePercent(): Promise<number | null> {
    const stats = await this.system.statfs(path.parse(process.cwd()).root);
    if (stats.blocks <= 0) {
      return null;
    }
    return round1(clampPercent((stats.bavail / stats.blocks) * 100));
  }
}
