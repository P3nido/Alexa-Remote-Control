import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import mqtt from "mqtt";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MockCloudHandle } from "../src/index.js";
import { buildCommand, runSendCommand } from "../src/cli/send-command.js";
import { runServer } from "../src/cli/server.js";
import { login, provisionDevice, sampleAck, startTestCloud } from "./helpers.js";

let cloud: MockCloudHandle;

beforeEach(async () => {
  cloud = await startTestCloud();
});
afterEach(async () => {
  await cloud.close();
});

function capture(): { out: string[]; err: string[]; io: { out: (l: string) => void; err: (l: string) => void } } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (l) => out.push(l), err: (l) => err.push(l) } };
}

describe("send-command CLI", () => {
  it("prints usage on --help and on missing arguments", async () => {
    const help = capture();
    expect(await runSendCommand(["--help"], {}, help.io)).toBe(0);
    expect(help.out.join("\n")).toContain("Usage:");

    const missing = capture();
    expect(await runSendCommand([], {}, missing.io)).toBe(2);
    expect(missing.err.join("\n")).toContain("--device and --action are required");

    const unknown = capture();
    expect(await runSendCommand(["--bogus"], {}, unknown.io)).toBe(2);
  });

  it("builds wire commands from flags", () => {
    expect(buildCommand({ action: "remote.key", key: "home" })).toMatchObject({ action: "remote.key", keyId: "home" });
    expect(buildCommand({ action: "source.select", source: "3" })).toMatchObject({ sourceId: 3 });
    expect(buildCommand({ action: "camera.capture.set", camera: "computer_webcam", enabled: "true" })).toMatchObject({
      payload: { cameraId: "computer_webcam", enabled: true },
    });
  });

  it("logs in, publishes, waits for the ack and sets the exit code from its status", async () => {
    const token = await login(cloud, "demo@remoterelay.test", "demo-password");
    const creds = await provisionDevice(cloud, token, "cli-pc");
    const device = mqtt.connect(creds.mqtt.endpoint, {
      clientId: creds.mqtt.clientId,
      username: creds.mqtt.username ?? undefined,
      password: creds.mqtt.password ?? undefined,
      reconnectPeriod: 0,
    });
    try {
      await new Promise<void>((resolve, reject) => {
        device.once("connect", () => resolve());
        device.once("error", reject);
      });
      await new Promise<void>((resolve, reject) =>
        device.subscribe(creds.mqtt.topics.command, { qos: 1 }, (error) => (error ? reject(error) : resolve())),
      );
      let nextStatus: "SUCCEEDED" | "FAILED" = "SUCCEEDED";
      device.on("message", (_topic, payload) => {
        const wire = JSON.parse(payload.toString("utf8")) as { commandId: string };
        device.publish(
          creds.mqtt.topics.ack,
          JSON.stringify(sampleAck({ commandId: wire.commandId, status: nextStatus })),
          { qos: 1 },
        );
      });

      const ok = capture();
      const code = await runSendCommand(
        ["--api", cloud.httpUrl, "--device", "cli-pc", "--action", "power.turn_off", "--timeout", "5"],
        {},
        ok.io,
      );
      expect(code).toBe(0);
      expect(JSON.parse(ok.out.join("\n"))).toMatchObject({ status: "SUCCEEDED", action: "power.turn_off" });

      nextStatus = "FAILED";
      const failed = capture();
      expect(
        await runSendCommand(["--api", cloud.httpUrl, "--device", "cli-pc", "--action", "remote.key", "--key", "home", "--timeout", "5"], {}, failed.io),
      ).toBe(1);
    } finally {
      await device.endAsync(true);
    }
  });

  it("reports login failures and ack timeouts", async () => {
    const badLogin = capture();
    expect(
      await runSendCommand(["--api", cloud.httpUrl, "--device", "x", "--action", "power.turn_off", "--password", "bad"], {}, badLogin.io),
    ).toBe(1);
    expect(badLogin.err.join("\n")).toContain("401");

    const token = await login(cloud, "demo@remoterelay.test", "demo-password");
    await provisionDevice(cloud, token, "silent-pc"); // never connects, so no ack arrives
    const timeout = capture();
    const code = await runSendCommand(
      ["--api", cloud.httpUrl, "--device", "silent-pc", "--action", "power.turn_off", "--timeout", "1"],
      {},
      { ...timeout.io, sleep: () => new Promise((resolve) => setTimeout(resolve, 100)) },
    );
    expect(code).toBe(1);
    expect(timeout.err.join("\n")).toContain("Timed out");
  });
});

describe("server CLI", () => {
  it("prints usage on --help without starting servers", async () => {
    expect(await runServer(["--help"], {})).toBe(0);
  });

  it("runs end to end as a tsx script (--help)", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
    const run = (script: string): { status: number | null; stdout: string } => {
      const result = spawnSync(process.execPath, ["--import", "tsx", join(root, "apps", "mock-cloud", "src", "cli", script), "--help"], {
        encoding: "utf8",
        cwd: root,
        timeout: 30_000,
      });
      return { status: result.status, stdout: result.stdout };
    };
    expect(run("server.ts")).toMatchObject({ status: 0 });
    expect(run("send-command.ts").stdout).toContain("Usage:");
  });
});
