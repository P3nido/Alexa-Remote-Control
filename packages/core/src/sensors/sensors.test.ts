import os from "node:os";
import { describe, expect, it } from "vitest";
import { SensorEntrySchema } from "@remoterelay/shared";
import type { DesktopConfig, MeetingPresenceProvider } from "@remoterelay/shared";
import { createManualClock } from "../util/index.js";
import { createRecordingProcessRunner } from "../power/index.js";
import { SystemSensorProvider, parseCustomSensorOutput } from "./index.js";

describe("parseCustomSensorOutput", () => {
  it("extracts the first finite number", () => {
    expect(parseCustomSensorOutput("number", "temp: 21.5 C, 3")).toBe(21.5);
    expect(parseCustomSensorOutput("number", "-4")).toBe(-4);
    expect(parseCustomSensorOutput("number", "no digits")).toBeNull();
  });

  it("maps binary and doorbell words", () => {
    for (const word of ["1", "true", "ON", " yes\n", "open", "Detected"]) {
      expect(parseCustomSensorOutput("binary", word)).toBe(true);
      expect(parseCustomSensorOutput("doorbell", word)).toBe(true);
    }
    for (const word of ["0", "false", "off", "no", "closed"]) {
      expect(parseCustomSensorOutput("binary", word)).toBe(false);
    }
    expect(parseCustomSensorOutput("binary", "maybe")).toBeNull();
  });
});

function base(id: string, category: "binary" | "number" | "camera", enabled: boolean) {
  return { id, category, enabled, pollIntervalSeconds: 60 };
}

function makeConfig(): DesktopConfig {
  const config = {
    sensors: {
      predefined: {
        meeting_presence: { ...base("meeting_presence", "binary", true), shareTitle: true },
        cpu_usage_percent: base("cpu_usage_percent", "number", true),
        gpu_usage_percent: base("gpu_usage_percent", "number", true),
        ram_usage_percent: base("ram_usage_percent", "number", true),
        disk_free_percent: base("disk_free_percent", "number", true),
        computer_screen: { ...base("computer_screen", "camera", false), captureEnabled: false, screenDeviceId: "" },
        computer_webcam: {
          ...base("computer_webcam", "camera", true),
          captureEnabled: true,
          webcamDeviceId: "",
          microphoneDeviceId: "",
        },
      },
      custom: [
        { id: "door", name: "Door", sensorType: "doorbell", command: "check-door", pollIntervalSeconds: 10, enabled: true },
        { id: "temp", name: "Temp", sensorType: "number", command: "read-temp", pollIntervalSeconds: 10, enabled: true },
        { id: "off", name: "Off", sensorType: "binary", command: "never", pollIntervalSeconds: 10, enabled: false },
      ],
    },
  };
  // Only the `sensors` branch is read by the provider.
  return config as unknown as DesktopConfig;
}

function cpuInfo(idle: number, busy: number): os.CpuInfo {
  return { model: "fake", speed: 1, times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } };
}

const meeting: MeetingPresenceProvider = {
  get: () =>
    Promise.resolve({
      available: true,
      inMeeting: true,
      meetingName: "Standup",
      source: "teams",
      updatedAt: "2026-01-01T00:00:00.000Z",
    }),
  onChange: () => () => undefined,
};

describe("SystemSensorProvider", () => {
  it("reads enabled sensors and passes the schema", async () => {
    let call = 0;
    const runner = {
      calls: [] as string[],
      run(file: string) {
        this.calls.push(file);
        return Promise.resolve({
          status: "completed" as const,
          exitCode: 0,
          stdout: file === "check-door" ? "open" : "22.5",
          stderr: "",
        });
      },
    };
    const provider = new SystemSensorProvider({
      runner,
      meeting,
      clock: createManualClock(),
      system: {
        cpus: () => {
          call += 1;
          return call <= 1 ? [cpuInfo(100, 0)] : [cpuInfo(150, 50)];
        },
        totalmem: () => 1000,
        freemem: () => 250,
        statfs: () => Promise.resolve({ bavail: 40, blocks: 100 }),
      },
    });
    const entries = await provider.readAll(makeConfig());
    for (const entry of entries) {
      expect(SensorEntrySchema.safeParse(entry).success).toBe(true);
    }
    const byId = new Map(entries.map((entry) => [entry.sensorId, entry]));
    expect(byId.get("cpu_usage_percent")?.value).toBe(50);
    expect(byId.get("ram_usage_percent")?.value).toBe(75);
    expect(byId.get("disk_free_percent")?.value).toBe(40);
    expect(byId.get("gpu_usage_percent")).toMatchObject({ available: false, value: null });
    expect(byId.get("meeting_presence")).toMatchObject({ value: true, meetingTitle: "Standup" });
    expect(byId.get("computer_webcam")).toMatchObject({ sensorType: "camera", value: true });
    expect(byId.has("computer_screen")).toBe(false);
    expect(byId.get("door")).toMatchObject({ sensorType: "doorbell", source: "custom", value: true });
    expect(byId.get("temp")).toMatchObject({ sensorType: "number", value: 22.5 });
    expect(byId.has("off")).toBe(false);
    expect(runner.calls).toEqual(["check-door", "read-temp"]);
  });

  it("marks custom sensors unavailable on failure and runs them with a shell", async () => {
    const runner = createRecordingProcessRunner({ status: "failed", exitCode: 1, stdout: "1" });
    const provider = new SystemSensorProvider({
      runner,
      system: {
        cpus: () => [cpuInfo(1, 1)],
        totalmem: () => 0,
        freemem: () => 0,
        statfs: () => Promise.reject(new Error("nope")),
      },
    });
    const entries = await provider.readAll(makeConfig());
    expect(entries.find((e) => e.sensorId === "door")).toMatchObject({ available: false, value: null });
    expect(entries.find((e) => e.sensorId === "ram_usage_percent")?.available).toBe(false);
    expect(entries.find((e) => e.sensorId === "disk_free_percent")?.available).toBe(false);
    expect(entries.find((e) => e.sensorId === "meeting_presence")?.available).toBe(false);
    expect(runner.calls[0]?.options).toMatchObject({ shell: true, timeoutMs: 10_000 });
  });

  it("never runs custom sensor commands when runCustomCommands is false (privileged service)", async () => {
    const runner = createRecordingProcessRunner({ stdout: "1" });
    const provider = new SystemSensorProvider({
      runner,
      runCustomCommands: false,
      system: { cpus: () => [cpuInfo(1, 1)], totalmem: () => 1, freemem: () => 1, statfs: async () => ({ bavail: 1, blocks: 2 }) },
    });
    const entries = await provider.readAll(makeConfig());
    expect(entries.find((e) => e.sensorId === "door")).toMatchObject({ available: false, value: null });
    expect(runner.calls).toHaveLength(0);
  });
});
