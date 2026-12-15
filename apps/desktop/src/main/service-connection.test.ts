import { describe, expect, it, vi } from "vitest";
import type {
  DaemonEvent,
  ServiceCommandRequest,
  ServiceCommandResult,
  ServiceHostApi,
} from "@remoterelay/shared";
import { createServiceConnection, type IpcClientFactoryOptions, type IpcClientLike } from "./service-connection.js";

const proxy = async (request: ServiceCommandRequest): Promise<ServiceCommandResult> => ({
  commandId: request.commandId,
  commandName: request.commandName,
  ok: true,
  route: "service_proxy_user_app",
  status: "SUCCEEDED",
  errorCode: null,
  errorMessage: null,
  execution: null,
  data: null,
  snapshot: null,
  rtcSession: null,
  powerState: null,
});

function fakeClient(connectError?: Error) {
  const eventListeners = new Set<(event: DaemonEvent) => void>();
  const stateListeners = new Set<(state: "connected" | "connecting" | "disconnected") => void>();
  const sendCommand = vi.fn(async (request: ServiceCommandRequest) => proxy(request));
  const client: IpcClientLike = {
    connected: !connectError,
    connect: async () => {
      if (connectError) {
        throw connectError;
      }
    },
    close: vi.fn(async () => undefined),
    sendCommand,
    onEvent: (listener) => {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
    onStateChange: (listener) => {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
  };
  return { client, sendCommand, eventListeners, stateListeners };
}

function fakeHost() {
  const attach = vi.fn();
  const host = {
    start: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    attachUserApp: attach,
    onEvent: vi.fn(() => () => undefined),
    syncAuth: vi.fn(async () => undefined),
    applyConfig: vi.fn(async () => undefined),
    executeCommand: vi.fn(async (request: ServiceCommandRequest) => proxy(request)),
  } as unknown as ServiceHostApi;
  return { host, attach };
}

const base = { endpoint: "pipe", agentId: "a", appVersion: "1", onProxyRequest: proxy };

describe("service connection", () => {
  it("uses the IPC client as role user_app with the proxy handler when the service is reachable", async () => {
    const { client, sendCommand, stateListeners } = fakeClient();
    const factory = vi.fn((_options: IpcClientFactoryOptions) => client);
    const createEmbeddedHost = vi.fn();
    const connection = createServiceConnection({ ...base, embeddedEnabled: true, createIpcClient: factory, createEmbeddedHost });
    const states: string[] = [];
    connection.onStateChange((state) => states.push(state.state));
    const state = await connection.start();
    expect(state).toMatchObject({ state: "connected", mode: "external_service", endpoint: "pipe" });
    expect(factory.mock.calls[0]?.[0]).toMatchObject({ role: "user_app", agentId: "a", onProxyRequest: proxy });
    expect(createEmbeddedHost).not.toHaveBeenCalled();

    await connection.syncAuth({ session: null });
    expect(sendCommand.mock.calls[0]?.[0]).toMatchObject({ commandName: "integration.alexa.credentials.sync", origin: "desktop_ui" });
    for (const listener of stateListeners) {
      listener("disconnected");
    }
    expect(connection.getState().state).toBe("disconnected");
    expect(states).toContain("disconnected");
  });

  it("falls back to the embedded host, attaches the user-app handler and relays its events", async () => {
    const { client } = fakeClient(new Error("ENOENT"));
    const { host, attach } = fakeHost();
    const connection = createServiceConnection({
      ...base,
      embeddedEnabled: true,
      createIpcClient: () => client,
      createEmbeddedHost: () => host,
    });
    const state = await connection.start();
    expect(state).toMatchObject({ state: "embedded", mode: "embedded", endpoint: null });
    expect(attach).toHaveBeenCalledWith(proxy);
    await connection.syncAuth({ session: null });
    expect(host.syncAuth).toHaveBeenCalledWith({ session: null });
    await connection.stop();
    expect(attach).toHaveBeenLastCalledWith(null);
    expect(host.stop).toHaveBeenCalled();
  });

  it("stays unavailable when embedding is disabled", async () => {
    const { client } = fakeClient(new Error("ENOENT"));
    const createEmbeddedHost = vi.fn();
    const connection = createServiceConnection({ ...base, embeddedEnabled: false, createIpcClient: () => client, createEmbeddedHost });
    const state = await connection.start();
    expect(state).toMatchObject({ state: "disconnected", mode: "unavailable", lastError: "ENOENT" });
    expect(createEmbeddedHost).not.toHaveBeenCalled();
    await expect(connection.getAlexaStatus()).rejects.toThrow("SERVICE_UNAVAILABLE");
  });

  it("reports an embedded start failure instead of throwing", async () => {
    const { client } = fakeClient(new Error("ENOENT"));
    const connection = createServiceConnection({
      ...base,
      embeddedEnabled: true,
      createIpcClient: () => client,
      createEmbeddedHost: () => {
        throw new Error("host exploded");
      },
    });
    expect(await connection.start()).toMatchObject({ state: "disconnected", mode: "unavailable", lastError: "host exploded" });
  });
});
