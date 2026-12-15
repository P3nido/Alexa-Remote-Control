import { afterEach, describe, expect, it } from "vitest";
import { ServiceIpcClient } from "@remoterelay/core";
import type { ServiceCommandRequest } from "@remoterelay/shared";
import { bringOnline, createE2e, createFakeUserApp, makeServiceResult, sendAlexa, waitFor, type E2eContext } from "./helpers.js";

let ctx: E2eContext | null = null;
let client: ServiceIpcClient | null = null;
afterEach(async () => {
  await client?.close();
  client = null;
  await ctx?.close();
  ctx = null;
});

describe("alexaMapping.extendedRouting", () => {
  it("remote.key and shortcut.run reach an in-process user app as remote.key.execute / ui.app.launch", async () => {
    ctx = await createE2e({ host: { alexaMapping: { extendedRouting: true } } });
    await bringOnline(ctx);
    const app = createFakeUserApp();
    ctx.host.attachUserApp(app.handler);

    const key = await sendAlexa(ctx, { action: "remote.key", keyId: "play_pause" });
    expect(key.status).toBe("SUCCEEDED");
    const shortcut = await sendAlexa(ctx, { action: "shortcut.run", shortcutId: "default-spotify-app" });
    expect(shortcut.status).toBe("SUCCEEDED");

    expect(app.seen.map((r) => r.commandName)).toEqual(["remote.key.execute", "ui.app.launch"]);
    expect(app.seen[0]?.args).toEqual({ keyId: "play_pause" });
    expect(app.seen[1]?.args).toEqual({ shortcutId: "default-spotify-app" });
    expect(app.seen.every((r) => r.origin === "alexa_mqtt")).toBe(true);
  });

  it("works over the IPC pipe and fails USER_SESSION_UNAVAILABLE without a user app", async () => {
    ctx = await createE2e({ ipc: true, host: { alexaMapping: { extendedRouting: true } } });
    await bringOnline(ctx);
    const none = await sendAlexa(ctx, { action: "remote.key", keyId: "volume_up" });
    expect(none).toMatchObject({ status: "FAILED", errorCode: "USER_SESSION_UNAVAILABLE" });

    const seen: ServiceCommandRequest[] = [];
    client = new ServiceIpcClient({
      endpoint: ctx.ipcEndpoint ?? "",
      agentId: "e2e-ext-user-app",
      role: "user_app",
      appVersion: "0.0.0-e2e",
      onProxyRequest: async (req) => {
        seen.push(req);
        return makeServiceResult(req);
      },
    });
    await client.connect();
    await waitFor(() => ctx!.host.getState().userAppConnected);
    expect((await sendAlexa(ctx, { action: "remote.key", keyId: "volume_up" })).status).toBe("SUCCEEDED");
    expect(seen[0]).toMatchObject({ commandName: "remote.key.execute", args: { keyId: "volume_up" } });
  });

  it("power.turn_on stays unsupported even with extended routing", async () => {
    ctx = await createE2e({ host: { alexaMapping: { extendedRouting: true } } });
    await bringOnline(ctx);
    const ack = await sendAlexa(ctx, { action: "power.turn_on" });
    expect(ack).toMatchObject({ status: "UNSUPPORTED", errorCode: "POWER_ON_REQUIRES_EXTERNAL_SENDER" });
  });
});
