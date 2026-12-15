import { describe, expect, it } from "vitest";
import { createDefaultDesktopConfig, verifyAppLockPassword } from "@remoterelay/core/policy";
import { buildDisabledLockSettings, buildEnabledLockSettings } from "./app-lock.js";

describe("app lock helpers", () => {
  const settings = createDefaultDesktopConfig().daemonSettings;

  it("rejects short and mismatched passwords", async () => {
    expect(await buildEnabledLockSettings(settings, "abc", "abc")).toEqual({ ok: false, error: "TOO_SHORT" });
    expect(await buildEnabledLockSettings(settings, "secret-1", "secret-2")).toEqual({ ok: false, error: "MISMATCH" });
  });

  it("enables with a verifiable hash and disables cleanly", async () => {
    const built = await buildEnabledLockSettings(settings, "secret-pass", "secret-pass");
    if (!built.ok) {
      throw new Error("expected ok");
    }
    expect(built.settings.appLockEnabled).toBe(true);
    expect(await verifyAppLockPassword("secret-pass", built.settings.appLockSalt, built.settings.appLockHash)).toBe(true);
    expect(await verifyAppLockPassword("wrong-pass", built.settings.appLockSalt, built.settings.appLockHash)).toBe(false);
    const disabled = buildDisabledLockSettings(built.settings);
    expect(disabled).toMatchObject({ appLockEnabled: false, appLockSalt: "", appLockHash: "" });
  });
});
