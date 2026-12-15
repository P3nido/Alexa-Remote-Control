import { afterEach, describe, expect, it } from "vitest";
import {
  DESKTOP_EVENT_CHANNELS,
  DESKTOP_INVOKE_METHODS,
  DESKTOP_SEND_CHANNELS,
  type DaemonEvent,
} from "@remoterelay/shared";
import { createMockDesktopApi } from "./mock-bridge.js";

const API_RECORD = (api: object): Record<string, unknown> => api as Record<string, unknown>;

describe("mock desktop bridge", () => {
  afterEach(() => undefined);

  it("implements all 48 invoke methods, 8 subscriptions and 2 send methods", () => {
    const api = API_RECORD(createMockDesktopApi());
    expect(DESKTOP_INVOKE_METHODS).toHaveLength(48);
    for (const method of DESKTOP_INVOKE_METHODS) {
      expect(typeof api[method], method).toBe("function");
    }
    const eventNames = Object.keys(DESKTOP_EVENT_CHANNELS);
    expect(eventNames).toHaveLength(8);
    for (const name of eventNames) {
      expect(typeof api[`on${name.charAt(0).toUpperCase()}${name.slice(1)}`], name).toBe("function");
    }
    for (const name of Object.keys(DESKTOP_SEND_CHANNELS)) {
      expect(typeof api[name], name).toBe("function");
    }
  });

  it("saveConfig applies only renderer-editable keys", async () => {
    const api = createMockDesktopApi();
    const before = await api.getConfig();
    const draft = { deviceLabel: "Office PC", subscriptionPlan: "ultimate", cloudDeviceId: "hijack" };
    const result = await api.saveConfig(draft as Parameters<typeof api.saveConfig>[0]);
    expect(result.ok).toBe(true);
    const after = await api.getConfig();
    expect(after.deviceLabel).toBe("Office PC");
    expect(after.subscriptionPlan).toBe(before.subscriptionPlan);
    expect(after.cloudDeviceId).toBe(before.cloudDeviceId);
  });

  it("signs in with seeded accounts and rejects bad credentials", async () => {
    const api = createMockDesktopApi();
    const bad = await api.authSignIn({ email: "demo@remoterelay.test", password: "nope" });
    expect(bad.ok).toBe(false);
    const good = await api.authSignIn({ email: "demo@remoterelay.test", password: "demo-password" });
    expect(good.ok).toBe(true);
    const snapshot = await api.getBootstrapSnapshot();
    expect(snapshot.config.auth.isAuthenticated).toBe(true);
    expect(snapshot.license.paidActive).toBe(true);
    await api.authSignOut();
    expect((await api.getBootstrapSnapshot()).license.paidActive).toBe(false);
  });

  it("device-code flow emits AUTH_DEVICE_CODE_ISSUED and can be cancelled", async () => {
    const api = createMockDesktopApi({ deviceCodeDelayMs: 10_000 });
    const seen: DaemonEvent[] = [];
    const off = api.onDaemonEvent((event) => seen.push(event));
    const pending = api.authStart();
    expect(seen.some((event) => event.type === "AUTH_DEVICE_CODE_ISSUED")).toBe(true);
    await api.authCancel();
    const result = await pending;
    expect(result.ok).toBe(false);
    off();
  });

  it("event subscriptions can be unsubscribed", async () => {
    const api = createMockDesktopApi();
    let count = 0;
    const off = api.onAuditTrailChanged(() => {
      count += 1;
    });
    await api.clearAuditTrail();
    off();
    await api.clearAuditTrail();
    expect(count).toBe(1);
  });
});
