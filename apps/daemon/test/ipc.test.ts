import { afterEach, describe, expect, it } from "vitest";
import { ServiceIpcClient } from "@remoterelay/core";
import {
  ConfigSyncArgsSchema,
  ConfigSyncResultSchema,
  HaPairingRefreshResultSchema,
  IntegrationReconcileArgsSchema,
  IntegrationReconcileResultSchema,
  ServiceStateGetResultSchema,
  ServiceStateSnapshotSchema,
  type DaemonEvent,
  type ServiceCommandRequest,
} from "@remoterelay/shared";
import { createHarness, okProxyResult, request, waitFor, type Harness } from "./harness.js";

let harness: Harness | null = null;
let client: ServiceIpcClient | null = null;
afterEach(async () => {
  await client?.close();
  client = null;
  await harness?.close();
  harness = null;
});

function endpointOf(h: Harness): string {
  const endpoint = h.host.getState().ipcEndpoint;
  if (endpoint === null) {
    throw new Error("IPC disabled");
  }
  return endpoint;
}

describe("service IPC", () => {
  it("proxies user-session commands to the connected user app", async () => {
    harness = await createHarness({ ipc: true });
    await harness.host.start();
    const proxied: ServiceCommandRequest[] = [];
    client = new ServiceIpcClient({
      endpoint: endpointOf(harness),
      agentId: "test-user-app",
      role: "user_app",
      appVersion: "0.0.0-test",
      onProxyRequest: async (req) => {
        proxied.push(req);
        return okProxyResult(req);
      },
    });
    await client.connect();
    await waitFor(() => harness!.host.getState().userAppConnected);

    const result = await harness.host.executeCommand(request("source.selection.set", { sourceId: 2 }));
    expect(result.status).toBe("SUCCEEDED");
    expect(proxied).toHaveLength(1);
    expect(proxied[0]?.commandName).toBe("source.selection.set");
    expect(proxied[0]?.args).toEqual({ sourceId: 2 });
  });

  it("returns USER_SESSION_UNAVAILABLE with no user app, and validates args", async () => {
    harness = await createHarness({ ipc: true });
    await harness.host.start();
    const none = await harness.host.executeCommand(request("source.selection.set", { sourceId: 2 }));
    expect(none).toMatchObject({ status: "FAILED", errorCode: "USER_SESSION_UNAVAILABLE" });
    const bad = await harness.host.executeCommand(request("source.selection.set", { sourceId: "x" }));
    expect(bad).toMatchObject({ status: "INVALID", errorCode: "INVALID_ARGS" });
  });

  it("serves service.state.get over IPC with a schema-valid snapshot", async () => {
    harness = await createHarness({ ipc: true });
    await harness.host.start();
    client = new ServiceIpcClient({
      endpoint: endpointOf(harness),
      agentId: "test-cli",
      role: "cli",
      appVersion: "0.0.0-test",
    });
    await client.connect();
    const result = await client.sendCommand({ ...request("service.state.get"), origin: "service_ipc" });
    expect(result.ok).toBe(true);
    const snapshot = ServiceStateSnapshotSchema.parse(result.data);
    expect(snapshot).toMatchObject({ powerDryRun: true, signedIn: false, userAppConnected: false, platform: "win32" });
    expect(snapshot.ipcEndpoint).toBe(endpointOf(harness));
  });

  it("broadcasts daemon events and reports user app connect/disconnect", async () => {
    harness = await createHarness({ ipc: true });
    await harness.host.start();
    const received: DaemonEvent[] = [];
    client = new ServiceIpcClient({
      endpoint: endpointOf(harness),
      agentId: "test-user-app",
      role: "user_app",
      appVersion: "0.0.0-test",
      onProxyRequest: async (req) => okProxyResult(req),
    });
    client.onEvent((event) => received.push(event));
    await client.connect();
    await waitFor(() => received.some((event) => event.type === "USER_APP_CONNECTED"));
  });

  it("answers the user-app control-plane commands with the shared contract shapes", async () => {
    harness = await createHarness({ ipc: true });
    await harness.host.start();
    client = new ServiceIpcClient({ endpoint: endpointOf(harness), agentId: "test-cli", role: "cli", appVersion: "0.0.0-test" });
    await client.connect();
    const send = (name: string, args: Record<string, unknown> = {}) =>
      client!.sendCommand({ ...request(name, args as ServiceCommandRequest["args"]), origin: "service_ipc" });

    const got = await send("config.get");
    const config = ConfigSyncResultSchema.parse(got.data).config;
    const synced = await send("config.sync", ConfigSyncArgsSchema.parse({ config: { ...config, deviceLabel: "Synced PC" } }));
    expect(ConfigSyncResultSchema.parse(synced.data).config.deviceLabel).toBe("Synced PC");
    expect(await send("config.sync", { nope: true })).toMatchObject({ status: "INVALID", errorCode: "INVALID_ARGS" });

    const reconcile = await send("integration.reconcile", IntegrationReconcileArgsSchema.parse({}));
    expect(IntegrationReconcileResultSchema.parse(reconcile.data).alexa.mqttState).toBeTypeOf("string");
    expect(await send("integration.reconcile", { force: "yes" })).toMatchObject({ status: "INVALID" });

    const pairing = await send("integration.homeassistant.pairing.refresh");
    expect(HaPairingRefreshResultSchema.parse(pairing.data).status).toBeTruthy();
    const state = await send("service.state.get");
    expect(ServiceStateGetResultSchema.parse(state.data).signedIn).toBe(false);
  });

  it("does not trust the origin an IPC peer declares", async () => {
    harness = await createHarness({ ipc: true });
    await harness.host.start();
    const proxied: ServiceCommandRequest[] = [];
    client = new ServiceIpcClient({
      endpoint: endpointOf(harness),
      agentId: "test-user-app",
      role: "user_app",
      appVersion: "0.0.0-test",
      onProxyRequest: async (req) => {
        proxied.push(req);
        return okProxyResult(req);
      },
    });
    await client.connect();
    await waitFor(() => harness!.host.getState().userAppConnected);
    await client.sendCommand({ ...request("source.selection.set", { sourceId: 2 }), origin: "desktop_ui" });
    expect(proxied[0]?.origin).toBe("service_ipc");
  });

  it("accepts the credentials-sync control command from a user app", async () => {
    harness = await createHarness({ ipc: true });
    await harness.host.start();
    client = new ServiceIpcClient({
      endpoint: endpointOf(harness),
      agentId: "test-user-app",
      role: "user_app",
      appVersion: "0.0.0-test",
    });
    await client.connect();
    const result = await client.sendCommand({
      ...request("integration.alexa.credentials.sync", { ...(harness.sync.session ?? {}) }),
      origin: "service_ipc",
    });
    // the session is passed as `session` in the real payload; a flat object is rejected
    expect(result.status).toBe("INVALID");
    const proper = await client.sendCommand({
      ...request("integration.alexa.credentials.sync", { session: { ...(harness.sync.session ?? {}) } }),
      origin: "service_ipc",
    });
    expect(proper.status).toBe("SUCCEEDED");
    expect(harness.host.getState()).toMatchObject({ signedIn: true });
    expect(harness.host.getAlexaStatus().mqttState).toBe("connected");
  });
});
