import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PlaintextTestProtector, createManualClock, createRecordingProcessRunner, silentLogger } from "@remoterelay/core";
import { DEFAULTS, ENV_VARS, ServiceStateSnapshotSchema } from "@remoterelay/shared";
import { AuthSessionManager } from "../src/auth-session.js";
import { createServiceHost, resolveServiceHostOptionsFromEnv } from "../src/index.js";
import { describeServiceHostOptions } from "../src/options.js";
import { bringOnline, createHarness, request, waitFor, type Harness } from "./harness.js";

let harness: Harness | null = null;
afterEach(async () => {
  await harness?.close();
  harness = null;
});

describe("resolveServiceHostOptionsFromEnv", () => {
  it("applies defaults", () => {
    const options = resolveServiceHostOptionsFromEnv({}, "linux");
    expect(options.apiBaseUrl).toBe(DEFAULTS.apiBaseUrl);
    expect(options.haBridgePort).toBe(DEFAULTS.haBridgePort);
    expect(options.powerDryRun).toBe(true);
    expect(options.ipcEndpoint).toBe(DEFAULTS.serviceIpcEndpointLinux);
  });

  it("reads overrides and only disables dry run for 0/false", () => {
    const env = {
      [ENV_VARS.API_BASE_URL]: "http://127.0.0.1:9999",
      [ENV_VARS.DATA_DIR]: "/tmp/rr-data",
      [ENV_VARS.HA_BRIDGE_PORT]: "0",
      [ENV_VARS.POWER_DRY_RUN]: "false",
      [ENV_VARS.SERVICE_IPC_ENDPOINT]: "/tmp/x.sock",
    };
    const options = resolveServiceHostOptionsFromEnv(env, "linux");
    expect(options).toMatchObject({
      apiBaseUrl: "http://127.0.0.1:9999",
      dataDir: "/tmp/rr-data",
      haBridgePort: 0,
      powerDryRun: false,
      ipcEndpoint: "/tmp/x.sock",
    });
    expect(resolveServiceHostOptionsFromEnv({ [ENV_VARS.POWER_DRY_RUN]: "no" }, "linux").powerDryRun).toBe(true);
  });

  it("print-config view carries no secrets", () => {
    const options = resolveServiceHostOptionsFromEnv({ SECRET_TOKEN: "abc" }, "linux");
    expect(JSON.stringify(describeServiceHostOptions(options))).not.toContain("abc");
  });
});

describe("service host lifecycle", () => {
  it("starts, reports state and stops idempotently", async () => {
    harness = await createHarness({ ipc: true });
    await harness.host.start();
    await harness.host.start();
    const state = harness.host.getState();
    expect(ServiceStateSnapshotSchema.safeParse(state).success).toBe(true);
    expect(state.alexa.mqttState).toBe("disabled");
    await Promise.all([harness.host.stop(), harness.host.stop()]);
    await harness.host.stop();
  });

  it("runs power commands through the recording runner only when not dry-run", async () => {
    harness = await createHarness({ host: { powerDryRun: false } });
    await harness.host.start();
    await harness.host.syncAuth(harness.sync);
    const result = await harness.host.executeCommand({ ...request("power.suspend"), origin: "test" });
    expect(result.status).toBe("SUCCEEDED");
    expect(result.powerState?.state).toBe("off");
    // the recording runner answers; no real command ran
    expect(harness.powerRunner.calls).toHaveLength(1);
    expect(harness.powerRunner.calls[0]?.file).toContain("powershell");
  });

  it("rejects power commands for an unauthenticated alexa origin", async () => {
    harness = await createHarness();
    await harness.host.start();
    const result = await harness.host.executeCommand({ ...request("power.off"), origin: "alexa_mqtt" });
    expect(result).toMatchObject({ status: "REJECTED", errorCode: "PLAN_REQUIRED" });
  });

  it("classifies unsupported and unknown commands", async () => {
    harness = await createHarness();
    await harness.host.start();
    expect((await harness.host.executeCommand(request("power.on"))).errorCode).toBe("POWER_ON_REQUIRES_EXTERNAL_SENDER");
    expect((await harness.host.executeCommand(request("nope.nothing"))).status).toBe("UNSUPPORTED");
  });

  it("applyConfig keeps service-owned subscription fields", async () => {
    harness = await createHarness();
    await harness.host.start();
    await harness.host.syncAuth(harness.sync); // fetches the pro license
    const before = await harness.host.executeCommand(request("config.get"));
    const config = (before.data as { config: Record<string, unknown> }).config;
    expect(config["subscriptionPlan"]).toBe("pro");
    const changed = { ...config, subscriptionPlan: "free", subscriptionActive: false, deviceLabel: "Renamed PC" };
    await harness.host.applyConfig(changed as never);
    const after = await harness.host.executeCommand(request("config.get"));
    const next = (after.data as { config: Record<string, unknown> }).config;
    expect(next["subscriptionPlan"]).toBe("pro");
    expect(next["deviceLabel"]).toBe("Renamed PC");
  });

  it("leaves no listeners behind after stop", async () => {
    const before = new Set(process.getActiveResourcesInfo().filter((name) => /Server|Socket/.test(name)));
    const baseline = process.getActiveResourcesInfo().filter((name) => /Server|Socket/.test(name)).length;
    expect(before.size).toBeGreaterThanOrEqual(0);
    harness = await createHarness({ ipc: true, host: { haBridgePort: 0 } });
    await bringOnline(harness);
    expect(harness.host.getHomeAssistantBridgeStatus().listening).toBe(true);
    await harness.close();
    harness = null;
    await waitFor(() => process.getActiveResourcesInfo().filter((name) => /Server|Socket/.test(name)).length <= baseline, 3000);
  });
});

describe("AuthSessionManager", () => {
  it("refreshes once on a 401 and retries", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rr-auth-"));
    try {
      const calls: string[] = [];
      const fetchImpl: typeof fetch = async (input, init) => {
        const url = String(input);
        const auth = new Headers(init?.headers).get("authorization");
        calls.push(`${new URL(url).pathname} ${auth ?? "-"}`);
        const json = (status: number, body: unknown): Response =>
          new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
        if (url.endsWith("/v1/auth/refresh")) {
          return json(200, {
            accessToken: "new-access",
            refreshToken: "new-refresh",
            idToken: "",
            tokenType: "Bearer",
            expiresIn: 3600,
            scope: "",
            userEmail: "a@b.test",
          });
        }
        return auth === "Bearer new-access" ? json(200, { devices: [] }) : json(401, { error: "UNAUTHORIZED", message: "expired" });
      };
      const manager = new AuthSessionManager({
        filePath: path.join(dir, "auth-session.json"),
        protector: new PlaintextTestProtector(),
        apiBaseUrl: "http://127.0.0.1:1",
        fetchImpl,
        clock: createManualClock("2026-01-01T00:00:00.000Z"),
        logger: silentLogger,
      });
      await manager.set({
        apiBaseUrl: "http://127.0.0.1:1",
        accessToken: "old-access",
        refreshToken: "old-refresh",
        expiresAt: "2026-01-01T01:00:00.000Z",
        userEmail: "a@b.test",
        cloudDeviceId: "dev-1",
      });
      const devices = await manager.call((api) => api.listDevices());
      expect(devices).toEqual([]);
      expect(calls).toEqual([
        "/v1/devices Bearer old-access",
        "/v1/auth/refresh -",
        "/v1/devices Bearer new-access",
      ]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("createServiceHost wiring", () => {
  it("accepts a bare option set", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rr-bare-"));
    const host = createServiceHost({
      dataDir: dir,
      apiBaseUrl: "http://127.0.0.1:1",
      ipcEndpoint: null,
      haBridgePort: null,
      sensorPollSeconds: null,
      logger: silentLogger,
      secretProtector: new PlaintextTestProtector(),
      processRunner: createRecordingProcessRunner(),
    });
    try {
      await host.start();
      expect(host.getState().alexa.enabled).toBe(false);
    } finally {
      await host.stop();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
