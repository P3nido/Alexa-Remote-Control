import { describe, expect, it } from "vitest";
import {
  APP_LOCK,
  DesktopConfigSchema,
  REMOTE_KEY_DEFINITIONS,
  type DesktopConfig,
  type ShortcutApp,
} from "@remoterelay/shared";
import {
  applyRendererDraft,
  buildSourcesPreview,
  createDefaultDesktopConfig,
  createDefaultRemoteBindings,
  createDefaultShortcutsApps,
  findActiveShortcut,
  hashAppLockPassword,
  normalizeDesktopConfig,
  resolvePowerActionForConfig,
  resolveRemoteBindingAction,
  selectActiveShortcuts,
  validateAppLockPassword,
  verifyAppLockPassword,
} from "./index.js";

const NOW = new Date("2026-06-01T12:00:00.000Z");

function withoutUpdatedAt(config: DesktopConfig): Omit<DesktopConfig, "updatedAt"> {
  const { updatedAt: _ignored, ...rest } = config;
  void _ignored;
  return rest;
}

function manyShortcuts(count: number): ShortcutApp[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `s${index + 1}`,
    name: `Source ${index + 1}`,
    type: "app" as const,
    target: `app${index + 1}`,
  }));
}

describe("createDefaultDesktopConfig", () => {
  it("matches the schema and documented defaults", () => {
    const config = createDefaultDesktopConfig({ now: NOW });
    expect(DesktopConfigSchema.parse(config)).toEqual(config);
    expect(config.cloudDeviceId).toMatch(/^current-pc-[0-9a-z]{8}$/);
    expect(config.deviceLabel).toBe("Current PC");
    expect(config.ecosystem).toEqual({ appleHome: true, homeAssistant: false, mobileApp: false, alexa: false, matter: false });
    expect(config.alexa.displayCategory).toBe("fan");
    expect(config.matter.mode).toBe("remote");
    expect(config.auth.provider).toBe("remoterelay-mock");
    expect(config.subscriptionPlan).toBe("unknown");
    expect(config.maxCustomSources).toBe(20);
    expect(config.remoteBindings).toHaveLength(REMOTE_KEY_DEFINITIONS.length);
    expect(config.shortcutsApps.map((s) => s.id)).toEqual(["default-spotify-app", "default-task-manager"]);
    expect(config.homeKitSourcesPreview.map((s) => s.sourceId)).toEqual([1, 2, 3]);
    expect(config.homeKitSourcesPreview[0]).toMatchObject({ sourceName: "Default Source", locked: true });
    expect(config.activeSourceId).toBe(1);
    expect(config.updatedAt).toBe(NOW.toISOString());
  });

  it("honours cloudDeviceId and random, generating valid HomeKit identities", () => {
    const config = createDefaultDesktopConfig({ now: NOW, cloudDeviceId: "pc-1", random: () => 0.5 });
    expect(config.cloudDeviceId).toBe("pc-1");
    expect(config.homeKitIdentity.username).toMatch(/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/);
    expect(config.homeKitIdentity.pincode).toMatch(/^\d{3}-\d{2}-\d{3}$/);
    expect(config.homeKitIdentity.setupId).toMatch(/^[A-Z0-9]{4}$/);
    // random() = 0 would yield 000-00-000, which must be rejected and retried
    let calls = 0;
    const config2 = createDefaultDesktopConfig({ now: NOW, random: () => (calls++ < 20 ? 0 : 0.7) });
    expect(config2.homeKitIdentity.pincode).not.toBe("000-00-000");
  });

  it("power_toggle defaults to shutdown and all bindings are system_default", () => {
    const bindings = createDefaultRemoteBindings();
    expect(bindings.every((b) => b.actionType === "system_default" && b.payload === "")).toBe(true);
    expect(bindings.find((b) => b.keyId === "power_toggle")?.systemPowerAction).toBe("shutdown");
    expect(bindings.filter((b) => b.systemPowerAction !== undefined)).toHaveLength(1);
    expect(createDefaultShortcutsApps()).toHaveLength(2);
  });
});

describe("normalizeDesktopConfig", () => {
  it("turns undefined, {}, and garbage into valid configs", () => {
    for (const input of [undefined, null, {}, [], "x", 42, { sensors: "no", remoteBindings: 7, auth: [] }]) {
      const result = normalizeDesktopConfig(input, { now: NOW });
      expect(() => DesktopConfigSchema.parse(result)).not.toThrow();
    }
  });

  it("is idempotent", () => {
    const messy = {
      cloudDeviceId: " my-pc ",
      macAddresses: ["aa-bb-cc-dd-ee-ff", "AA:BB:CC:DD:EE:FF", "zz", "00:00:00:00:00:00"],
      sensors: {
        custom: Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, command: "echo 1", pollIntervalSeconds: 1, sensorType: "number" })),
        predefined: { cpu_usage_percent: { enabled: "yes", pollIntervalSeconds: 5 } },
      },
      remoteBindings: [{ keyId: "home", actionType: "app", payload: "Notepad", sourceOverrides: [{ sourceId: "3", actionType: "web_url", payload: "https://x.test" }] }],
      activeSourceId: "99",
    };
    const once = normalizeDesktopConfig(messy, { now: NOW });
    const twice = normalizeDesktopConfig(once, { now: NOW });
    expect(withoutUpdatedAt(twice)).toEqual(withoutUpdatedAt(once));
    const defaults = createDefaultDesktopConfig({ now: NOW });
    const again = normalizeDesktopConfig(defaults, { now: NOW });
    expect(withoutUpdatedAt(again)).toEqual(withoutUpdatedAt(defaults));
  });

  it("drops bad MACs and caps custom sensors with minimum polls", () => {
    const config = normalizeDesktopConfig(
      {
        macAddresses: ["aa-bb-cc-dd-ee-ff", "AA:BB:CC:DD:EE:FF", "nope", "ff:ff:ff:ff:ff:ff"],
        sensors: {
          custom: [
            ...Array.from({ length: 7 }, (_, i) => ({ id: `n${i}`, command: "x", sensorType: "number", pollIntervalSeconds: 5 })),
          ],
        },
      },
      { now: NOW },
    );
    expect(config.macAddresses).toEqual(["AA:BB:CC:DD:EE:FF"]);
    expect(config.sensors.custom).toHaveLength(5);
    expect(config.sensors.custom.every((s) => s.pollIntervalSeconds === 60)).toBe(true);

    const doorbell = normalizeDesktopConfig(
      { sensors: { custom: [{ id: "bell", command: "x", sensorType: "doorbell", pollIntervalSeconds: 1 }] } },
      { now: NOW },
    );
    expect(doorbell.sensors.custom[0]?.pollIntervalSeconds).toBe(2);
  });

  it("normalizes remote action mapping", () => {
    const config = normalizeDesktopConfig(
      {
        remoteBindings: [
          { keyId: "home", actionType: "system_default", payload: "leftover" },
          { keyId: "back", actionType: "nothing", payload: "leftover" },
          { keyId: "info", actionType: "app", payload: "" },
          {
            keyId: "ok",
            actionType: "app",
            payload: "Calc",
            sourceOverrides: [
              { sourceId: 2, actionType: "web_url", payload: "https://a.test" },
              { sourceId: 2, actionType: "app", payload: "dup" },
              { sourceId: 0, actionType: "app", payload: "bad" },
            ],
          },
          { keyId: "bogus", actionType: "app", payload: "x" },
          { keyId: "power_toggle", actionType: "system_default", systemPowerAction: "hibernate" },
        ],
      },
      { now: NOW },
    );
    const find = (id: string) => config.remoteBindings.find((b) => b.keyId === id);
    expect(find("home")).toMatchObject({ actionType: "system_default", payload: "" });
    expect(find("back")).toMatchObject({ actionType: "nothing", payload: "" });
    expect(find("info")).toMatchObject({ actionType: "system_default", payload: "" });
    expect(find("ok")?.sourceOverrides).toEqual([{ sourceId: 2, actionType: "web_url", payload: "https://a.test" }]);
    expect(find("bogus")).toBeUndefined();
    expect(find("power_toggle")?.systemPowerAction).toBe("hibernate");
    expect(config.remoteBindings.map((b) => b.keyId)).toEqual(REMOTE_KEY_DEFINITIONS.map((d) => d.keyId));
  });

  it("never lets doorbell be system_default", () => {
    const a = normalizeDesktopConfig({ doorbell: { enabled: true, actionType: "system_default", payload: "x" } }, { now: NOW });
    expect(a.doorbell).toEqual({ enabled: true, actionType: "nothing", payload: "" });
    const b = normalizeDesktopConfig({ doorbell: { actionType: "app", payload: "" } }, { now: NOW });
    expect(b.doorbell.actionType).toBe("nothing");
    const c = normalizeDesktopConfig({ doorbell: { actionType: "web_url", payload: "https://d.test" } }, { now: NOW });
    expect(c.doorbell).toMatchObject({ actionType: "web_url", payload: "https://d.test" });
  });

  it("falls back activeSourceId to 1 when missing from the preview", () => {
    expect(normalizeDesktopConfig({ activeSourceId: 3 }, { now: NOW }).activeSourceId).toBe(3);
    expect(normalizeDesktopConfig({ activeSourceId: 4 }, { now: NOW }).activeSourceId).toBe(1);
    expect(normalizeDesktopConfig({ activeSourceId: "x" }, { now: NOW }).activeSourceId).toBe(1);
  });

  it("regenerates an invalid HomeKit identity and keeps a valid one", () => {
    const valid = { username: "AA:BB:CC:DD:EE:FF", pincode: "314-15-926", setupId: "AB12", generatedAt: "2026-01-01T00:00:00.000Z" };
    expect(normalizeDesktopConfig({ homeKitIdentity: valid }, { now: NOW }).homeKitIdentity).toEqual(valid);
    const trivial = normalizeDesktopConfig({ homeKitIdentity: { ...valid, pincode: "123-45-678" } }, { now: NOW });
    expect(trivial.homeKitIdentity.pincode).not.toBe("123-45-678");
  });

  it("disables app lock without salt/hash and unknown language falls back to en", () => {
    const config = normalizeDesktopConfig({ daemonSettings: { appLockEnabled: true, language: "xx" } }, { now: NOW });
    expect(config.daemonSettings.appLockEnabled).toBe(false);
    expect(config.daemonSettings.language).toBe("en");
    const locked = normalizeDesktopConfig(
      { daemonSettings: { appLockEnabled: true, appLockSalt: "c2FsdA==", appLockHash: "aGFzaA==", language: "pt-BR" } },
      { now: NOW },
    );
    expect(locked.daemonSettings).toMatchObject({ appLockEnabled: true, language: "pt-BR" });
  });

  it("recomputes maxCustomSources and the preview from the subscription", () => {
    const shortcuts = manyShortcuts(30);
    const free = normalizeDesktopConfig({ shortcutsApps: shortcuts }, { now: NOW });
    expect(free.maxCustomSources).toBe(20);
    expect(free.shortcutsApps).toHaveLength(30);
    expect(free.homeKitSourcesPreview).toHaveLength(21);
    const ultimate = normalizeDesktopConfig(
      { shortcutsApps: shortcuts, subscriptionActive: true, subscriptionPlan: "ultimate", subscriptionStatus: "active" },
      { now: NOW },
    );
    expect(ultimate.maxCustomSources).toBe(40);
    expect(ultimate.homeKitSourcesPreview).toHaveLength(31);
  });
});

describe("sources", () => {
  it("buildSourcesPreview numbers from 2 and caps", () => {
    const preview = buildSourcesPreview(manyShortcuts(5), 3);
    expect(preview.map((p) => p.sourceId)).toEqual([1, 2, 3, 4]);
    expect(preview[1]).toMatchObject({ sourceName: "Source 1", sourceType: "app", originShortcutId: "s1", locked: false });
  });

  it("selects and finds only plan-allowed shortcuts", () => {
    const config = normalizeDesktopConfig({ shortcutsApps: manyShortcuts(25) }, { now: NOW });
    expect(selectActiveShortcuts(config, NOW.getTime())).toHaveLength(20);
    expect(findActiveShortcut(config, "s20", NOW.getTime())?.id).toBe("s20");
    expect(findActiveShortcut(config, "s21", NOW.getTime())).toBeNull();
    expect(findActiveShortcut(config, "  ", NOW.getTime())).toBeNull();
  });
});

describe("applyRendererDraft", () => {
  it("applies editable keys and ignores owned ones", () => {
    const persisted = normalizeDesktopConfig(
      { cloudDeviceId: "dev-1", subscriptionPlan: "pro", subscriptionActive: true, subscriptionStatus: "active" },
      { now: NOW },
    );
    const result = applyRendererDraft(
      persisted,
      {
        deviceLabel: "Office PC",
        ecosystem: { ...persisted.ecosystem, alexa: true },
        cloudDeviceId: "hacked",
        subscriptionPlan: "ultimate",
        subscriptionActive: false,
        auth: { ...persisted.auth, isAuthenticated: true },
        cloudDevices: [],
        homeKitIdentity: { username: "AA:BB:CC:DD:EE:FF", pincode: "314-15-926", setupId: "ZZZZ", generatedAt: "x" },
      },
      NOW.getTime(),
    );
    expect(result.deviceLabel).toBe("Office PC");
    expect(result.ecosystem.alexa).toBe(true);
    expect(result.cloudDeviceId).toBe("dev-1");
    expect(result.subscriptionPlan).toBe("pro");
    expect(result.subscriptionActive).toBe(true);
    expect(result.auth.isAuthenticated).toBe(false);
    expect(result.homeKitIdentity).toEqual(persisted.homeKitIdentity);
  });

  it("ignores invalid values and non-record drafts", () => {
    const persisted = createDefaultDesktopConfig({ now: NOW });
    const result = applyRendererDraft(persisted, { ecosystem: "nope", deviceLabel: 5 }, NOW.getTime());
    expect(result.ecosystem).toEqual(persisted.ecosystem);
    expect(result.deviceLabel).toBe(persisted.deviceLabel);
    expect(applyRendererDraft(persisted, null, NOW.getTime()).deviceLabel).toBe(persisted.deviceLabel);
  });

  it("caps shortcuts at the plan limit but never below what is stored", () => {
    const persisted = normalizeDesktopConfig({ shortcutsApps: manyShortcuts(25) }, { now: NOW });
    const grown = applyRendererDraft(persisted, { shortcutsApps: manyShortcuts(30) }, NOW.getTime());
    expect(grown.shortcutsApps).toHaveLength(25);
    const shrunk = applyRendererDraft(persisted, { shortcutsApps: manyShortcuts(3) }, NOW.getTime());
    expect(shrunk.shortcutsApps).toHaveLength(3);
    const fresh = createDefaultDesktopConfig({ now: NOW });
    expect(applyRendererDraft(fresh, { shortcutsApps: manyShortcuts(30) }, NOW.getTime()).shortcutsApps).toHaveLength(20);
  });

  it("rebuilds the sources preview and re-validates activeSourceId", () => {
    const persisted = createDefaultDesktopConfig({ now: NOW });
    const result = applyRendererDraft(persisted, { shortcutsApps: manyShortcuts(4), activeSourceId: 5 }, NOW.getTime());
    expect(result.homeKitSourcesPreview.map((p) => p.sourceId)).toEqual([1, 2, 3, 4, 5]);
    expect(result.activeSourceId).toBe(5);
    const bad = applyRendererDraft(persisted, { activeSourceId: 9 }, NOW.getTime());
    expect(bad.activeSourceId).toBe(1);
  });
});

describe("remote bindings resolution", () => {
  it("resolves power action and binding actions", () => {
    const config = normalizeDesktopConfig(
      {
        remoteBindings: [
          { keyId: "power_toggle", actionType: "system_default", systemPowerAction: "suspend" },
          {
            keyId: "home",
            actionType: "app",
            payload: "Start",
            sourceOverrides: [{ sourceId: 2, actionType: "web_url", payload: "https://h.test" }],
          },
        ],
      },
      { now: NOW },
    );
    expect(resolvePowerActionForConfig(config)).toBe("suspend");
    expect(resolveRemoteBindingAction(config, "power_toggle")).toEqual({
      actionType: "system_default",
      payload: "",
      systemPowerAction: "suspend",
    });
    expect(resolveRemoteBindingAction(config, "home")).toEqual({ actionType: "app", payload: "Start" });
    expect(resolveRemoteBindingAction(config, "home", 2)).toEqual({ actionType: "web_url", payload: "https://h.test" });
    expect(resolveRemoteBindingAction(config, "home", 3)).toEqual({ actionType: "app", payload: "Start" });
    expect(resolveRemoteBindingAction(config, " HOME ")).toEqual({ actionType: "app", payload: "Start" });
    expect(resolveRemoteBindingAction(config, "nope")).toBeNull();
  });

  it("falls back to shutdown", () => {
    const config = { ...createDefaultDesktopConfig({ now: NOW }), remoteBindings: [] };
    expect(resolvePowerActionForConfig(config)).toBe("shutdown");
  });
});

describe("app lock", () => {
  it("validates passwords", () => {
    expect(validateAppLockPassword("12345", "12345")).toBe("TOO_SHORT");
    expect(validateAppLockPassword("123456", "123457")).toBe("MISMATCH");
    expect(validateAppLockPassword("123456", "123456")).toBeNull();
  });

  it("hash/verify round trip", async () => {
    const { salt, hash } = await hashAppLockPassword("correct horse");
    expect(atob(salt)).toHaveLength(APP_LOCK.saltBytes);
    expect(atob(hash)).toHaveLength(APP_LOCK.keyBytes);
    expect(await verifyAppLockPassword("correct horse", salt, hash)).toBe(true);
    expect(await verifyAppLockPassword("wrong horse", salt, hash)).toBe(false);
    expect(await verifyAppLockPassword("correct horse", salt, "AAAA")).toBe(false);
    expect(await verifyAppLockPassword("correct horse", "%%%", hash)).toBe(false);
  });

  it("is deterministic for a given salt and random otherwise", async () => {
    const first = await hashAppLockPassword("secret1");
    const again = await hashAppLockPassword("secret1", first.salt);
    expect(again).toEqual(first);
    const other = await hashAppLockPassword("secret1");
    expect(other.salt).not.toBe(first.salt);
  });
});
