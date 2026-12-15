import { request as httpRequest } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { HA_BRIDGE_ROUTES, HA_PAIRING_CODE_TTL_SECONDS } from "@remoterelay/shared";
import type { HaDeviceResponse, SecureStore, ServiceCommandRequest, ServiceCommandResult } from "@remoterelay/shared";
import { createManualClock } from "../util/index.js";
import { HomeAssistantBridgeServer } from "./ha-bridge-server.js";

const DEVICE: HaDeviceResponse = {
  deviceId: "dev-1",
  displayName: "Test PC",
  platform: "windows",
  powerState: { state: "on", reason: null, updatedAt: "2026-01-01T00:00:00.000Z" },
  sensors: [],
  sources: [],
  activeSourceId: 1,
} as unknown as HaDeviceResponse;

function resultFor(request: ServiceCommandRequest): ServiceCommandResult {
  return {
    commandId: request.commandId,
    commandName: request.commandName,
    ok: true,
    route: "service",
    status: "SUCCEEDED",
    errorCode: null,
    errorMessage: null,
    execution: null,
    data: null,
    snapshot: null,
    rtcSession: null,
    powerState: null,
  };
}

const servers: HomeAssistantBridgeServer[] = [];

async function setup(extra: { tokenStore?: SecureStore<{ tokenHashes: string[] }> } = {}) {
  const clock = createManualClock();
  const executed: ServiceCommandRequest[] = [];
  const bridge = new HomeAssistantBridgeServer({
    port: 0,
    clock,
    getDevice: async () => DEVICE,
    executeCommand: async (request) => {
      executed.push(request);
      return resultFor(request);
    },
    ...extra,
  });
  servers.push(bridge);
  const { port } = await bridge.start();
  const base = `http://127.0.0.1:${port}`;
  const pair = async (): Promise<string> => {
    const code = bridge.refreshPairingCode().pairingCode;
    const res = await fetch(base + HA_BRIDGE_ROUTES.pairingExchange, {
      method: "POST",
      body: JSON.stringify({ pairingCode: code, clientName: "ha" }),
    });
    const body = (await res.json()) as { token: string };
    return body.token;
  };
  return { bridge, base, clock, executed, pair };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.stop()));
});

describe("HomeAssistantBridgeServer", () => {
  it("rejects non-loopback hosts", () => {
    expect(
      () => new HomeAssistantBridgeServer({ host: "0.0.0.0", port: 0, executeCommand: async (r) => resultFor(r), getDevice: async () => DEVICE }),
    ).toThrow();
  });

  it("serves health without auth and binds to 127.0.0.1", async () => {
    const { base, bridge } = await setup();
    const res = await fetch(base + HA_BRIDGE_ROUTES.health);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, service: "remoterelay-ha-bridge", paired: false });
    expect(bridge.status().host).toBe("127.0.0.1");
    expect(bridge.status().listening).toBe(true);
  });

  it("handles 404 and 405", async () => {
    const { base } = await setup();
    expect((await fetch(base + "/nope")).status).toBe(404);
    const res = await fetch(base + HA_BRIDGE_ROUTES.health, { method: "POST" });
    expect(res.status).toBe(405);
    expect(await res.json()).toHaveProperty("error");
  });

  it("rejects a foreign Host header (DNS rebinding guard)", async () => {
    const { base } = await setup();
    const port = Number(new URL(base).port);
    const statusFor = (hostHeader: string) =>
      new Promise<number>((resolve, reject) => {
        const req = httpRequest(
          { host: "127.0.0.1", port, path: HA_BRIDGE_ROUTES.health, headers: { host: hostHeader } },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
        req.end();
      });
    expect(await statusFor(`evil.example.test:${port}`)).toBe(421);
    expect(await statusFor(`localhost:${port}`)).toBe(200);
    expect(await statusFor(`127.0.0.1:${port}`)).toBe(200);
  });

  it("burns the pairing code after repeated wrong guesses", async () => {
    const { base, bridge } = await setup();
    const code = bridge.refreshPairingCode().pairingCode ?? "";
    const wrong = code === "000000" ? "111111" : "000000";
    const post = (pairingCode: string) =>
      fetch(base + HA_BRIDGE_ROUTES.pairingExchange, { method: "POST", body: JSON.stringify({ pairingCode, clientName: "ha" }) });
    for (let i = 0; i < 5; i += 1) {
      expect((await post(wrong)).status).toBe(401);
    }
    expect(bridge.status().pairingCode).toBeNull();
    expect((await post(code)).status).toBe(401);
    expect(bridge.refreshPairingCode().pairingCode).toMatch(/^\d{6}$/);
  });

  it("pairs with the right code, rejects wrong and reused codes", async () => {
    const { base, bridge } = await setup();
    const code = bridge.refreshPairingCode().pairingCode;
    expect(code).toMatch(/^\d{6}$/);
    const wrong = code === "000000" ? "111111" : "000000";
    const post = (pairingCode: string) =>
      fetch(base + HA_BRIDGE_ROUTES.pairingExchange, {
        method: "POST",
        body: JSON.stringify({ pairingCode, clientName: "ha" }),
      });
    expect((await post(wrong)).status).toBe(401);
    const ok = await post(code ?? "");
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { token: string; deviceId: string };
    expect(body.token.length).toBeGreaterThanOrEqual(43);
    expect(body.deviceId).toBe("dev-1");
    expect((await post(code ?? "")).status).toBe(401);
    expect(bridge.status().pairedClients).toBe(1);
    expect(bridge.status().pairingCode).toBeNull();
  });

  it("rejects malformed exchange bodies", async () => {
    const { base } = await setup();
    const res = await fetch(base + HA_BRIDGE_ROUTES.pairingExchange, { method: "POST", body: "{not json" });
    expect(res.status).toBe(400);
    const res2 = await fetch(base + HA_BRIDGE_ROUTES.pairingExchange, { method: "POST", body: "{}" });
    expect(res2.status).toBe(400);
  });

  it("rejects an expired code", async () => {
    const { base, bridge, clock } = await setup();
    const code = bridge.refreshPairingCode().pairingCode;
    clock.advance((HA_PAIRING_CODE_TTL_SECONDS + 1) * 1000);
    expect(bridge.status().pairingCode).toBeNull();
    const res = await fetch(base + HA_BRIDGE_ROUTES.pairingExchange, {
      method: "POST",
      body: JSON.stringify({ pairingCode: code, clientName: "ha" }),
    });
    expect(res.status).toBe(401);
  });

  it("refreshPairingCode returns a status with expiry", async () => {
    const { bridge } = await setup();
    const status = bridge.refreshPairingCode();
    expect(status.pairingCodeExpiresAt).not.toBeNull();
    expect(bridge.refreshPairingCode().pairingCodeExpiresAt).not.toBeNull();
  });

  it("requires a bearer for /device and /commands", async () => {
    const { base, pair } = await setup();
    expect((await fetch(base + HA_BRIDGE_ROUTES.device)).status).toBe(401);
    expect((await fetch(base + HA_BRIDGE_ROUTES.device, { headers: { authorization: "Bearer bogus" } })).status).toBe(401);
    expect(
      (await fetch(base + HA_BRIDGE_ROUTES.commands, { method: "POST", body: JSON.stringify({ commandName: "power.off" }) })).status,
    ).toBe(401);
    const token = await pair();
    const res = await fetch(base + HA_BRIDGE_ROUTES.device, { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ deviceId: "dev-1" });
  });

  it("validates and executes commands with origin home_assistant", async () => {
    const { base, pair, executed, bridge } = await setup();
    const token = await pair();
    const headers = { authorization: `Bearer ${token}` };
    const bad = await fetch(base + HA_BRIDGE_ROUTES.commands, {
      method: "POST",
      headers,
      body: JSON.stringify({ commandName: "format.disk" }),
    });
    expect(bad.status).toBe(400);
    expect(executed).toHaveLength(0);

    const res = await fetch(base + HA_BRIDGE_ROUTES.commands, {
      method: "POST",
      headers,
      body: JSON.stringify({ commandName: "source.selection.set", args: { sourceId: 2 } }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ServiceCommandResult;
    expect(body.ok).toBe(true);
    expect(body.commandName).toBe("source.selection.set");
    expect(executed[0]).toMatchObject({ origin: "home_assistant", args: { sourceId: 2 } });
    expect(executed[0]?.commandId.startsWith("ha-")).toBe(true);
    expect(bridge.status().lastCommandAt).not.toBeNull();
  });

  it("returns 500 JSON when the command executor throws", async () => {
    const bridge = new HomeAssistantBridgeServer({
      port: 0,
      getDevice: async () => DEVICE,
      executeCommand: async () => {
        throw new Error("boom");
      },
    });
    servers.push(bridge);
    const { port } = await bridge.start();
    const base = `http://127.0.0.1:${port}`;
    const code = bridge.refreshPairingCode().pairingCode;
    const paired = (await (
      await fetch(base + HA_BRIDGE_ROUTES.pairingExchange, { method: "POST", body: JSON.stringify({ pairingCode: code, clientName: "x" }) })
    ).json()) as { token: string };
    const res = await fetch(base + HA_BRIDGE_ROUTES.commands, {
      method: "POST",
      headers: { authorization: `Bearer ${paired.token}` },
      body: JSON.stringify({ commandName: "power.off" }),
    });
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: "internal_error" });
  });

  it("rejects bodies over 64 KiB with 413", async () => {
    const { base } = await setup();
    const res = await fetch(base + HA_BRIDGE_ROUTES.pairingExchange, {
      method: "POST",
      body: JSON.stringify({ pairingCode: "123456", clientName: "x".repeat(70 * 1024) }),
    });
    expect(res.status).toBe(413);
  });

  it("persists only token hashes and reloads them", async () => {
    let saved: { tokenHashes: string[] } | null = null;
    const store: SecureStore<{ tokenHashes: string[] }> = {
      load: async () => saved,
      save: async (value) => {
        saved = value;
      },
      clear: async () => {
        saved = null;
      },
    };
    const first = await setup({ tokenStore: store });
    const token = await first.pair();
    expect(saved).not.toBeNull();
    const hashes = (saved as unknown as { tokenHashes: string[] }).tokenHashes;
    expect(hashes).toHaveLength(1);
    expect(hashes[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(hashes).not.toContain(token);
    await first.bridge.stop();

    const second = await setup({ tokenStore: store });
    expect(second.bridge.status().pairedClients).toBe(1);
    const res = await fetch(second.base + HA_BRIDGE_ROUTES.device, { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
  });

  it("reports not listening after stop", async () => {
    const { bridge } = await setup();
    await bridge.stop();
    expect(bridge.status()).toMatchObject({ listening: false, port: null });
  });
});
