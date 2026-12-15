import { describe, expect, it } from "vitest";
import { SnapshotResultSchema } from "@remoterelay/shared";
import type { DesktopConfig, ExecutionResult, MeetingPresence, ProcessRunner } from "@remoterelay/shared";
import { MockCameraAdapter } from "./camera.js";
import { DryRunInputAdapter, ProcessInputAdapter } from "./input.js";
import { StaticMeetingPresenceProvider } from "./meeting.js";
import { StubRtcSessionHandler } from "./rtc.js";
import { createStubIntegrationAdapter } from "./stub-adapters.js";

interface Call {
  file: string;
  args: readonly string[];
  shell: boolean | undefined;
}

function recorder(): ProcessRunner & { calls: Call[] } {
  const calls: Call[] = [];
  const result: ExecutionResult = { status: "completed", exitCode: 0, stdout: "", stderr: "" };
  return {
    calls,
    run: async (file, args, options) => {
      calls.push({ file, args, shell: options?.shell });
      return result;
    },
  };
}

describe("stub integration adapters", () => {
  it("reports stub state and homekit pincode from config", async () => {
    const config = { homeKitIdentity: { pincode: "123-45-678" } } as unknown as DesktopConfig;
    const homekit = createStubIntegrationAdapter("homekit", { getConfig: () => config });
    await homekit.start();
    const status = await homekit.status();
    expect(status.integration).toBe("homekit");
    expect(status.state).toBe("stub");
    expect(status.message).toMatch(/out of scope/);
    expect(status.pairing?.setupCode).toBe("123-45-678");
    expect(status.details).toEqual({ started: true });
    expect((await homekit.resetPairing()).state).toBe("stub");
    await homekit.stop();
    expect((await homekit.status()).details).toEqual({ started: false });
  });

  it("matter has no setup code and tolerates missing config", async () => {
    const matter = createStubIntegrationAdapter("matter");
    expect(matter.name).toBe("matter");
    expect((await matter.status()).pairing?.setupCode).toBeNull();
    const homekit = createStubIntegrationAdapter("homekit", { getConfig: () => null });
    expect((await homekit.status()).pairing?.setupCode).toBeNull();
  });
});

describe("MockCameraAdapter", () => {
  it("returns schema-valid snapshots and records capture flags", async () => {
    const camera = new MockCameraAdapter();
    const snap = await camera.snapshot("computer_webcam");
    expect(SnapshotResultSchema.safeParse(snap).success).toBe(true);
    expect(snap.mimeType).toBe("image/jpeg");
    expect(snap.byteLength).toBeGreaterThan(0);
    expect(Buffer.from(snap.imageBase64, "base64")[0]).toBe(0xff);
    expect(camera.isCaptureEnabled("computer_webcam")).toBe(false);
    await camera.setCaptureEnabled("computer_webcam", true);
    expect(camera.isCaptureEnabled("computer_webcam")).toBe(true);
    const devices = await camera.listDevices();
    expect(devices.map((d) => d.kind)).toEqual(["video", "screen"]);
  });
});

describe("DryRunInputAdapter", () => {
  it("returns dry_run and records calls", async () => {
    const input = new DryRunInputAdapter();
    expect((await input.pressRemoteKey("ok")).status).toBe("dry_run");
    expect((await input.launchTarget({ type: "app", target: "notepad" })).status).toBe("dry_run");
    expect(input.calls).toEqual([
      { kind: "key", keyId: "ok" },
      { kind: "launch", type: "app", target: "notepad" },
    ]);
  });
});

describe("ProcessInputAdapter", () => {
  it("skips on non-windows platforms", async () => {
    const runner = recorder();
    const input = new ProcessInputAdapter({ runner, platform: "linux" });
    expect((await input.pressRemoteKey("ok")).status).toBe("skipped");
    expect((await input.launchTarget({ type: "app", target: "x" })).status).toBe("skipped");
    expect(runner.calls).toHaveLength(0);
  });

  it("launches apps and urls through cmd start", async () => {
    const runner = recorder();
    const input = new ProcessInputAdapter({ runner, platform: "win32" });
    await input.launchTarget({ type: "app", target: "notepad.exe" });
    await input.launchTarget({ type: "web_url", target: "https://example.test/a?b=1" });
    expect(runner.calls[0]).toMatchObject({ file: "cmd.exe", args: ["/c", "start", "", "notepad.exe"] });
    expect(runner.calls[1]?.args).toEqual(["/c", "start", "", "https://example.test/a?b=1"]);
  });

  it("rejects unsafe urls, metacharacters and empty targets", async () => {
    const runner = recorder();
    const input = new ProcessInputAdapter({ runner, platform: "win32" });
    expect((await input.launchTarget({ type: "web_url", target: "file:///c:/x" })).status).toBe("failed");
    expect((await input.launchTarget({ type: "web_url", target: "javascript:alert(1)" })).status).toBe("failed");
    expect((await input.launchTarget({ type: "web_url", target: "https://a.test/&calc" })).status).toBe("failed");
    expect((await input.launchTarget({ type: "app", target: "a & calc" })).status).toBe("failed");
    expect((await input.launchTarget({ type: "app", target: "  " })).status).toBe("failed");
    expect((await input.launchTarget({ type: "terminal_command", target: "" })).status).toBe("failed");
    expect((await input.launchTarget({ type: "nothing", target: "" })).status).toBe("skipped");
    expect(runner.calls).toHaveLength(0);
  });

  it("runs terminal commands with shell:true", async () => {
    const runner = recorder();
    const input = new ProcessInputAdapter({ runner, platform: "win32" });
    await input.launchTarget({ type: "terminal_command", target: "echo hi" });
    expect(runner.calls[0]).toMatchObject({ file: "echo hi", shell: true });
  });

  it("maps keys to SendKeys through powershell", async () => {
    const runner = recorder();
    const input = new ProcessInputAdapter({ runner, platform: "win32" });
    await input.pressRemoteKey("play_pause");
    await input.pressRemoteKey("up");
    await input.pressRemoteKey("num_7");
    const scripts = runner.calls.map((c) => c.args[c.args.length - 1]);
    expect(runner.calls[0]?.file).toBe("powershell.exe");
    expect(scripts[0]).toContain("WScript.Shell");
    expect(scripts[0]).toContain("[char]0xB3");
    expect(scripts[1]).toContain("{UP}");
    expect(scripts[2]).toContain("'7'");
    const failed = await input.pressRemoteKey("power_toggle");
    expect(failed.status).toBe("failed");
    expect(runner.calls).toHaveLength(3);
  });
});

describe("StaticMeetingPresenceProvider", () => {
  it("defaults to unavailable and emits on set", async () => {
    const provider = new StaticMeetingPresenceProvider();
    expect((await provider.get()).available).toBe(false);
    const seen: MeetingPresence[] = [];
    const off = provider.onChange((p) => seen.push(p));
    const next: MeetingPresence = {
      available: true,
      inMeeting: true,
      meetingName: "Standup",
      source: "zoom",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    provider.set(next);
    expect(seen).toEqual([next]);
    expect(await provider.get()).toEqual(next);
    off();
    provider.set({ ...next, inMeeting: false });
    expect(seen).toHaveLength(1);
  });
});

describe("StubRtcSessionHandler", () => {
  it("returns a stub SDP answer", async () => {
    const answer = await new StubRtcSessionHandler().handleOffer({ sessionId: "s 1", cameraId: "computer_webcam", sdp: "v=0" });
    expect(answer.format).toBe("SDP");
    expect(answer.value.startsWith("v=0")).toBe(true);
    expect(answer.value).toContain("a=x-remoterelay-stub");
    expect(answer.value).toContain("a=sendonly");
  });
});
