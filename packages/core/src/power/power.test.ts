import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type dgram from "node:dgram";
import {
  NodeProcessRunner,
  PowerController,
  buildMagicPacket,
  createPowerCommand,
  createRecordingProcessRunner,
  resolvePowerDryRun,
  sendWakeOnLan,
} from "./index.js";

describe("createPowerCommand", () => {
  it("builds windows commands", () => {
    expect(createPowerCommand("shutdown", "win32")).toMatchObject({ file: "shutdown.exe", args: ["/s", "/t", "0"] });
    expect(createPowerCommand("shutdown", "win32", { force: true }).args).toEqual(["/s", "/t", "0", "/f"]);
    expect(createPowerCommand("hibernate", "win32")).toMatchObject({ file: "shutdown.exe", args: ["/h"] });
    const suspend = createPowerCommand("suspend", "win32");
    expect(suspend.file).toBe("powershell.exe");
    expect(suspend.args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-Command"]);
    expect(suspend.args[3]).toContain("System.Windows.Forms");
    expect(suspend.args[3]).toContain("SetSuspendState('Suspend', $false, $false)");
  });

  it("builds linux commands", () => {
    expect(createPowerCommand("shutdown", "linux")).toMatchObject({ file: "systemctl", args: ["poweroff"] });
    expect(createPowerCommand("hibernate", "linux").args).toEqual(["hibernate"]);
    expect(createPowerCommand("suspend", "linux").args).toEqual(["suspend"]);
  });

  it("builds darwin commands", () => {
    expect(createPowerCommand("shutdown", "darwin")).toMatchObject({ file: "shutdown", args: ["-h", "now"] });
    expect(createPowerCommand("hibernate", "darwin")).toMatchObject({ file: "pmset", args: ["sleepnow"] });
    expect(createPowerCommand("suspend", "darwin")).toMatchObject({ file: "pmset", args: ["sleepnow"] });
  });

  it("throws on unsupported platforms", () => {
    expect(() => createPowerCommand("shutdown", "freebsd")).toThrow("UNSUPPORTED_PLATFORM");
  });
});

describe("resolvePowerDryRun", () => {
  it("is true unless explicitly 0/false", () => {
    expect(resolvePowerDryRun({})).toBe(true);
    expect(resolvePowerDryRun({ REMOTERELAY_POWER_DRY_RUN: "1" })).toBe(true);
    expect(resolvePowerDryRun({ REMOTERELAY_POWER_DRY_RUN: "yes" })).toBe(true);
    expect(resolvePowerDryRun({ REMOTERELAY_POWER_DRY_RUN: "garbage" })).toBe(true);
    expect(resolvePowerDryRun({ REMOTERELAY_POWER_DRY_RUN: "0" })).toBe(false);
    expect(resolvePowerDryRun({ REMOTERELAY_POWER_DRY_RUN: "false" })).toBe(false);
  });
});

describe("PowerController", () => {
  it("never calls the runner in dry-run", async () => {
    const runner = createRecordingProcessRunner();
    const controller = new PowerController({ runner, platform: "win32", dryRun: true });
    const result = await controller.execute("shutdown");
    expect(result.status).toBe("dry_run");
    expect(result.exitCode).toBeNull();
    expect(result.stdout).toContain("shutdown");
    expect(runner.calls).toHaveLength(0);
  });

  it("passes the exact spec to the (fake) runner when not dry-run", async () => {
    const runner = createRecordingProcessRunner({ stdout: "done" });
    const controller = new PowerController({ runner, platform: "linux", dryRun: false });
    const result = await controller.execute("suspend");
    expect(result.status).toBe("completed");
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0]).toMatchObject({ file: "systemctl", args: ["suspend"] });
  });

  it("forwards force and reports unsupported platforms without throwing", async () => {
    const runner = createRecordingProcessRunner();
    await new PowerController({ runner, platform: "win32", dryRun: false }).execute("shutdown", { force: true });
    expect(runner.calls[0]?.args).toEqual(["/s", "/t", "0", "/f"]);
    const bad = await new PowerController({ runner, platform: "plan9", dryRun: false }).execute("shutdown");
    expect(bad.status).toBe("failed");
    expect(bad.stderr).toBe("UNSUPPORTED_PLATFORM");
    expect(runner.calls).toHaveLength(1);
  });
});

describe("buildMagicPacket", () => {
  it("is 102 bytes: 6x0xFF then 16 MACs", () => {
    const packet = buildMagicPacket("aa:bb:cc:dd:ee:01");
    expect(packet.length).toBe(102);
    expect(Array.from(packet.slice(0, 6))).toEqual([255, 255, 255, 255, 255, 255]);
    for (let rep = 0; rep < 16; rep += 1) {
      expect(Array.from(packet.slice(6 + rep * 6, 12 + rep * 6))).toEqual([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0x01]);
    }
  });

  it("throws on invalid MACs", () => {
    expect(() => buildMagicPacket("nope")).toThrow();
    expect(() => buildMagicPacket("00:00:00:00:00:00")).toThrow();
  });
});

describe("sendWakeOnLan", () => {
  it("sends through a fake socket with broadcast enabled", async () => {
    const sent: Array<{ packet: Uint8Array; port: number; address: string }> = [];
    let broadcast = false;
    let closed = false;
    const fake = Object.assign(new EventEmitter(), {
      bind(cb: () => void) {
        cb();
      },
      setBroadcast(flag: boolean) {
        broadcast = flag;
      },
      send(packet: Uint8Array, port: number, address: string, cb: (error: Error | null) => void) {
        sent.push({ packet, port, address });
        cb(null);
      },
      close() {
        closed = true;
      },
    });
    const createSocket = ((): dgram.Socket => fake as unknown as dgram.Socket) as unknown as typeof dgram.createSocket;
    await sendWakeOnLan("AA-BB-CC-DD-EE-01", { createSocket });
    expect(broadcast).toBe(true);
    expect(closed).toBe(true);
    expect(sent[0]).toMatchObject({ port: 9, address: "255.255.255.255" });
    expect(sent[0]?.packet.length).toBe(102);
  });

  it("rejects on an invalid MAC before touching a socket", async () => {
    await expect(sendWakeOnLan("bad")).rejects.toThrow();
  });
});

describe("NodeProcessRunner", () => {
  const runner = new NodeProcessRunner();

  it("runs a harmless child process", async () => {
    const result = await runner.run(process.execPath, ["-e", "process.stdout.write('ok')"]);
    expect(result).toMatchObject({ status: "completed", exitCode: 0, stdout: "ok" });
  });

  it("reports timeouts", async () => {
    const result = await runner.run(process.execPath, ["-e", "setTimeout(()=>{},10000)"], { timeoutMs: 300 });
    expect(result.status).toBe("timeout");
  });

  it("reports failures without throwing", async () => {
    const exit = await runner.run(process.execPath, ["-e", "process.exit(3)"]);
    expect(exit).toMatchObject({ status: "failed", exitCode: 3 });
    const missing = await runner.run("definitely-not-a-real-binary-xyz", []);
    expect(missing.status).toBe("failed");
    expect(missing.exitCode).toBeNull();
  });
});
