import { describe, expect, it, vi } from "vitest";
import {
  DESKTOP_EVENT_CHANNELS,
  DESKTOP_INVOKE_CHANNELS,
  DESKTOP_SEND_CHANNELS,
} from "@remoterelay/shared";
import { buildDesktopApi, eventSubscriberName, type IpcRendererLike } from "./build-api.js";

type Listener = (event: unknown, ...args: unknown[]) => void;

function fakeIpcRenderer() {
  const listeners = new Map<string, Set<Listener>>();
  const invoke = vi.fn(async (_channel: string, ..._args: unknown[]) => "result");
  const send = vi.fn();
  const ipc: IpcRendererLike = {
    invoke,
    send,
    on: (channel, listener) => {
      const set = listeners.get(channel) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(channel, set);
    },
    removeListener: (channel, listener) => {
      listeners.get(channel)?.delete(listener);
    },
  };
  return { ipc, invoke, send, listeners };
}

describe("buildDesktopApi", () => {
  it("exposes exactly 48 invoke methods, 8 on* subscriptions and 2 senders", () => {
    const { ipc } = fakeIpcRenderer();
    const api = buildDesktopApi(ipc) as unknown as Record<string, unknown>;
    const keys = Object.keys(api);
    const onKeys = keys.filter((key) => /^on[A-Z]/.test(key));
    const invokeKeys = keys.filter((key) => key in DESKTOP_INVOKE_CHANNELS);
    const sendKeys = keys.filter((key) => key in DESKTOP_SEND_CHANNELS);
    expect(invokeKeys).toHaveLength(48);
    expect(onKeys).toHaveLength(8);
    expect(sendKeys).toHaveLength(2);
    expect(keys).toHaveLength(58);
    for (const key of keys) {
      expect(typeof api[key]).toBe("function");
    }
  });

  it("routes every invoke method to its channel with the arguments untouched", async () => {
    const { ipc, invoke } = fakeIpcRenderer();
    const api = buildDesktopApi(ipc) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    for (const [method, channel] of Object.entries(DESKTOP_INVOKE_CHANNELS)) {
      invoke.mockClear();
      await expect(api[method]?.({ a: 1 }, 2)).resolves.toBe("result");
      expect(invoke).toHaveBeenCalledWith(channel, { a: 1 }, 2);
    }
  });

  it("subscribes on the right channel, strips the electron event and unsubscribes", () => {
    const { ipc, listeners } = fakeIpcRenderer();
    const api = buildDesktopApi(ipc) as unknown as Record<string, (handler: (payload: unknown) => void) => () => void>;
    for (const [name, channel] of Object.entries(DESKTOP_EVENT_CHANNELS)) {
      const handler = vi.fn();
      const unsubscribe = api[eventSubscriberName(name)]?.(handler);
      const registered = [...(listeners.get(channel) ?? [])];
      expect(registered).toHaveLength(1);
      registered[0]?.({ sender: "secret electron event" }, { value: name });
      expect(handler).toHaveBeenCalledExactlyOnceWith({ value: name });
      unsubscribe?.();
      expect(listeners.get(channel)?.size).toBe(0);
    }
  });

  it("names subscriptions onDaemonEvent style", () => {
    expect(eventSubscriberName("daemonEvent")).toBe("onDaemonEvent");
    expect(eventSubscriberName("alexaRtcSessionCommand")).toBe("onAlexaRtcSessionCommand");
  });

  it("sends fire-and-forget payloads on the send channels", () => {
    const { ipc, send } = fakeIpcRenderer();
    const api = buildDesktopApi(ipc);
    const result = { requestId: "r", sessionId: "s", ok: true, answer: null, errorCode: null, errorMessage: null };
    api.submitAlexaRtcSessionCommandResult(result);
    api.emitAlexaRtcDiagnosticEvent({ type: "ALEXA_CAMERA_RTC_TEST", sessionId: null, meta: {} });
    expect(send).toHaveBeenNthCalledWith(1, DESKTOP_SEND_CHANNELS.submitAlexaRtcSessionCommandResult, result);
    expect(send).toHaveBeenNthCalledWith(2, DESKTOP_SEND_CHANNELS.emitAlexaRtcDiagnosticEvent, {
      type: "ALEXA_CAMERA_RTC_TEST",
      sessionId: null,
      meta: {},
    });
  });
});
