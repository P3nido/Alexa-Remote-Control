import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startMockCloud, type MockCloudHandle } from "@remoterelay/mock-cloud";
import { bringOnline, createE2e, waitFor, type E2eContext } from "./helpers.js";

let ctx: E2eContext | null = null;
let restarted: MockCloudHandle | null = null;
let dataDir: string | null = null;
afterEach(async () => {
  await ctx?.close();
  ctx = null;
  await restarted?.close();
  restarted = null;
  if (dataDir) {
    await fs.rm(dataDir, { recursive: true, force: true });
    dataDir = null;
  }
});

function portOf(url: string): number {
  return Number(new URL(url).port);
}

describe("broker restart", () => {
  it("the daemon reconnects by itself and serves commands again", async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rr-e2e-cloud-"));
    const dataFile = path.join(dataDir, "cloud.json");
    ctx = await createE2e({
      cloud: { dataFile },
      host: { env: { REMOTERELAY_ALEXA_MQTT_RECONNECT_PERIOD_MS: "1000" } },
    });
    await bringOnline(ctx);
    const events: string[] = [];
    ctx.host.onEvent((event) => events.push(event.type));

    const first = await ctx.cloud.publishCommand(ctx.device.id, { action: "power.turn_off" });
    expect((await ctx.cloud.waitForAck(ctx.device.id, first.commandId, 8000)).status).toBe("SUCCEEDED");

    // stop the cloud (HTTP + broker) and bring it back on the same ports with the same state
    const httpPort = portOf(ctx.cloud.httpUrl);
    const mqttPort = portOf(ctx.cloud.mqttUrl);
    await ctx.cloud.close();
    await waitFor(() => ctx!.host.getAlexaStatus().mqttState !== "connected");
    restarted = await startMockCloud({ host: "127.0.0.1", httpPort, mqttPort, dataFile });

    await waitFor(() => ctx!.host.getAlexaStatus().mqttState === "connected", 15_000);
    expect(events).toContain("ALEXA_MQTT_READY");

    const second = await restarted.publishCommand(ctx.device.id, { action: "power.turn_off" });
    const ack = await restarted.waitForAck(ctx.device.id, second.commandId, 8000);
    expect(ack.status).toBe("SUCCEEDED");
    expect(ack.result.executionStatus).toBe("dry_run");
    expect(ctx.powerRunner.calls).toHaveLength(0);
  });
});
