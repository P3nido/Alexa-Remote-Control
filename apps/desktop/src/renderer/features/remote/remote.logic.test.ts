import { describe, expect, it } from "vitest";
import { createDefaultRemoteBindings } from "@remoterelay/core/policy";
import {
  buildTestPayload,
  ensureAllKeys,
  removeSourceOverride,
  setBindingAction,
  setBindingPayload,
  setPowerAction,
  setSourceOverride,
} from "./remote.logic.js";

describe("remote binding edits", () => {
  const base = ensureAllKeys(createDefaultRemoteBindings());
  const find = (bindings: typeof base, keyId: string) => bindings.find((binding) => binding.keyId === keyId);

  it("covers all 27 keys, filling missing ones", () => {
    expect(base).toHaveLength(27);
    const sparse = ensureAllKeys(base.slice(0, 3));
    expect(sparse).toHaveLength(27);
    expect(find(sparse, "num_0")).toMatchObject({ actionType: "system_default", payload: "" });
    expect(find(sparse, "power_toggle")?.systemPowerAction).toBe("shutdown");
  });

  it("clears the payload when switching to system_default or nothing", () => {
    let edited = setBindingAction(base, "home", "web_url");
    edited = setBindingPayload(edited, "home", "https://example.test");
    expect(find(edited, "home")).toMatchObject({ actionType: "web_url", payload: "https://example.test" });
    expect(find(setBindingAction(edited, "home", "system_default"), "home")?.payload).toBe("");
    expect(find(setBindingAction(edited, "home", "nothing"), "home")?.payload).toBe("");
  });

  it("ignores payload edits for payload-less actions", () => {
    const edited = setBindingPayload(base, "home", "ignored");
    expect(find(edited, "home")?.payload).toBe("");
  });

  it("keeps the payload when switching between payload actions", () => {
    let edited = setBindingAction(base, "back", "terminal_command");
    edited = setBindingPayload(edited, "back", "notepad");
    expect(find(setBindingAction(edited, "back", "app"), "back")?.payload).toBe("notepad");
  });

  it("sets the power action only on power_toggle", () => {
    expect(find(setPowerAction(base, "power_toggle", "hibernate"), "power_toggle")?.systemPowerAction).toBe("hibernate");
    expect(find(setPowerAction(base, "home", "hibernate"), "home")?.systemPowerAction).toBeUndefined();
  });

  it("manages per-source overrides and clears payloads for system_default/nothing", () => {
    let edited = setSourceOverride(base, "ok", 3, "app", "calc");
    edited = setSourceOverride(edited, "ok", 2, "nothing", "stale");
    expect(find(edited, "ok")?.sourceOverrides).toEqual([
      { sourceId: 2, actionType: "nothing", payload: "" },
      { sourceId: 3, actionType: "app", payload: "calc" },
    ]);
    expect(find(removeSourceOverride(edited, "ok", 2), "ok")?.sourceOverrides).toHaveLength(1);
  });

  it("builds test payloads with the power action only for the power key", () => {
    const power = setPowerAction(base, "power_toggle", "suspend");
    expect(buildTestPayload(find(power, "power_toggle")!, undefined)).toEqual({
      actionType: "system_default",
      payload: "",
      keyId: "power_toggle",
      systemPowerAction: "suspend",
    });
    const custom = setBindingPayload(setBindingAction(base, "home", "app"), "home", "calc");
    expect(buildTestPayload(find(custom, "home")!)).toEqual({ actionType: "app", payload: "calc", keyId: "home" });
  });
});
