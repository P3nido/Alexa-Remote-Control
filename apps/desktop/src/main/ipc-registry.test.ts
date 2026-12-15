import { describe, expect, it, vi } from "vitest";
import {
  DESKTOP_EVENT_CHANNELS,
  DESKTOP_INVOKE_CHANNELS,
  DESKTOP_SEND_CHANNELS,
  ok,
  type DesktopInvokeMethod,
} from "@remoterelay/shared";
import type { DesktopController } from "./controller/types.js";
import { forwardDesktopEvents, registerDesktopIpc, type IpcListener, type IpcMainLike } from "./ipc-registry.js";

function fakeIpcMain() {
  const handlers = new Map<string, IpcListener>();
  const listeners = new Map<string, IpcListener>();
  const ipcMain: IpcMainLike = {
    handle: (channel, listener) => {
      handlers.set(channel, listener);
    },
    on: (channel, listener) => {
      listeners.set(channel, listener);
    },
    removeHandler: (channel) => {
      handlers.delete(channel);
    },
    removeListener: (channel) => {
      listeners.delete(channel);
    },
  };
  return { ipcMain, handlers, listeners };
}

function fakeController(overrides: Partial<Record<DesktopInvokeMethod, (...args: unknown[]) => Promise<unknown>>> = {}) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const controller: Record<string, unknown> = {
    events: { on: vi.fn(() => () => undefined) },
    send: {
      submitAlexaRtcSessionCommandResult: vi.fn(),
      emitAlexaRtcDiagnosticEvent: vi.fn(),
    },
  };
  for (const method of Object.keys(DESKTOP_INVOKE_CHANNELS)) {
    controller[method] =
      overrides[method as DesktopInvokeMethod] ??
      (async (...args: unknown[]) => {
        calls.push({ method, args });
        return ok(null);
      });
  }
  return { controller: controller as unknown as DesktopController, calls };
}

const EVENT = {} as const;

describe("registerDesktopIpc", () => {
  it("registers 48 invoke handlers and 2 send listeners on the right channels", () => {
    const { ipcMain, handlers, listeners } = fakeIpcMain();
    const { controller } = fakeController();
    const registration = registerDesktopIpc({ ipcMain, controller });
    expect(registration.handlerCount).toBe(48);
    expect([...handlers.keys()].sort()).toEqual(Object.values(DESKTOP_INVOKE_CHANNELS).sort());
    expect([...listeners.keys()].sort()).toEqual(Object.values(DESKTOP_SEND_CHANNELS).sort());
    registration.dispose();
    expect(handlers.size).toBe(0);
    expect(listeners.size).toBe(0);
  });

  it("rejects an invalid payload with INVALID_ARGUMENT before calling the controller", async () => {
    const { ipcMain, handlers } = fakeIpcMain();
    const { controller, calls } = fakeController();
    registerDesktopIpc({ ipcMain, controller });
    const result = await handlers.get(DESKTOP_INVOKE_CHANNELS.authSignIn)?.(EVENT, { email: "not-an-email", password: "x" });
    expect(result).toMatchObject({ ok: false, errorCode: "INVALID_ARGUMENT" });
    const missing = await handlers.get(DESKTOP_INVOKE_CHANNELS.acceptLegalTerms)?.(EVENT);
    expect(missing).toMatchObject({ ok: false, errorCode: "INVALID_ARGUMENT" });
    expect(calls).toHaveLength(0);
  });

  it("passes the zod-parsed payload (unknown keys stripped) to the controller", async () => {
    const { ipcMain, handlers } = fakeIpcMain();
    const { controller, calls } = fakeController();
    registerDesktopIpc({ ipcMain, controller });
    await handlers.get(DESKTOP_INVOKE_CHANNELS.saveConfig)?.(EVENT, { deviceLabel: "PC", cloudDeviceId: "evil" });
    expect(calls).toEqual([{ method: "saveConfig", args: [{ deviceLabel: "PC" }] }]);
  });

  it("turns a throwing ActionResult handler into INTERNAL_ERROR", async () => {
    const { ipcMain, handlers } = fakeIpcMain();
    const { controller } = fakeController({
      authSignOut: async () => {
        throw new Error("boom");
      },
    });
    registerDesktopIpc({ ipcMain, controller });
    const result = await handlers.get(DESKTOP_INVOKE_CHANNELS.authSignOut)?.(EVENT);
    expect(result).toEqual({ ok: false, errorCode: "INTERNAL_ERROR", errorMessage: "boom" });
  });

  it("lets data handlers reject so the renderer sees the failure", async () => {
    const { ipcMain, handlers } = fakeIpcMain();
    const { controller } = fakeController({
      getConfig: async () => {
        throw new Error("disk gone");
      },
    });
    registerDesktopIpc({ ipcMain, controller });
    await expect(handlers.get(DESKTOP_INVOKE_CHANNELS.getConfig)?.(EVENT)).rejects.toThrow("disk gone");
  });

  it("refuses untrusted senders", async () => {
    const { ipcMain, handlers, listeners } = fakeIpcMain();
    const { controller, calls } = fakeController();
    registerDesktopIpc({ ipcMain, controller, isTrustedSender: () => false });
    expect(await handlers.get(DESKTOP_INVOKE_CHANNELS.authCancel)?.(EVENT)).toMatchObject({ ok: false, errorCode: "FORBIDDEN" });
    await expect(handlers.get(DESKTOP_INVOKE_CHANNELS.getConfig)?.(EVENT)).rejects.toThrow("FORBIDDEN");
    listeners.get(DESKTOP_SEND_CHANNELS.emitAlexaRtcDiagnosticEvent)?.(EVENT, {});
    expect(calls).toHaveLength(0);
    expect(controller.send.emitAlexaRtcDiagnosticEvent).not.toHaveBeenCalled();
  });

  it("dispatches send channels to the controller", () => {
    const { ipcMain, listeners } = fakeIpcMain();
    const { controller } = fakeController();
    registerDesktopIpc({ ipcMain, controller });
    const payload = { requestId: "r" };
    listeners.get(DESKTOP_SEND_CHANNELS.submitAlexaRtcSessionCommandResult)?.(EVENT, payload);
    expect(controller.send.submitAlexaRtcSessionCommandResult).toHaveBeenCalledWith(payload);
  });
});

describe("forwardDesktopEvents", () => {
  it("subscribes to all 8 events and forwards them on their channels", () => {
    const handlers = new Map<string, (payload: unknown) => void>();
    const dispose = vi.fn();
    const controller = {
      events: {
        on: (name: string, handler: (payload: unknown) => void) => {
          handlers.set(name, handler);
          return dispose;
        },
      },
    } as unknown as DesktopController;
    const send = vi.fn();
    const stop = forwardDesktopEvents({ controller, send });
    expect(handlers.size).toBe(8);
    handlers.get("daemonEvent")?.({ id: "e" });
    expect(send).toHaveBeenCalledWith(DESKTOP_EVENT_CHANNELS.daemonEvent, { id: "e" });
    stop();
    expect(dispose).toHaveBeenCalledTimes(8);
  });
});
