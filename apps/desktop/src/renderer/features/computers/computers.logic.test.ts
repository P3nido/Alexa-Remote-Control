import { describe, expect, it } from "vitest";
import type { CloudDevice } from "@remoterelay/shared";
import {
  addMacAddress,
  computeActiveWindow,
  isDisabledByPlan,
  removeMacAddress,
  sortDevices,
  validateDisplayName,
} from "./computers.logic.js";

function device(overrides: Partial<CloudDevice>): CloudDevice {
  return {
    id: "d1",
    displayName: "PC",
    platform: "windows",
    localIp: null,
    macAddresses: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    isActive: true,
    activationRank: 1,
    maxActiveDevices: 3,
    disabledReason: null,
    ...overrides,
  };
}

describe("mac editing", () => {
  it("normalizes and appends a valid MAC", () => {
    expect(addMacAddress([], "aa-bb-cc-dd-ee-ff")).toEqual({ ok: true, macs: ["AA:BB:CC:DD:EE:FF"] });
  });
  it("rejects invalid, zero and broadcast MACs", () => {
    expect(addMacAddress([], "nope")).toEqual({ ok: false, error: "INVALID" });
    expect(addMacAddress([], "00:00:00:00:00:00")).toEqual({ ok: false, error: "INVALID" });
    expect(addMacAddress([], "ff:ff:ff:ff:ff:ff")).toEqual({ ok: false, error: "INVALID" });
  });
  it("ignores duplicates and enforces the 32 entry cap", () => {
    expect(addMacAddress(["AA:BB:CC:DD:EE:FF"], "aabbccddeeff")).toEqual({ ok: true, macs: ["AA:BB:CC:DD:EE:FF"] });
    const full = Array.from({ length: 32 }, (_, index) => `02:00:00:00:00:${index.toString(16).padStart(2, "0")}`);
    expect(addMacAddress(full, "AA:BB:CC:DD:EE:FF")).toEqual({ ok: false, error: "LIMIT" });
  });
  it("removes a MAC", () => {
    expect(removeMacAddress(["A", "B"], "A")).toEqual(["B"]);
  });
});

describe("device helpers", () => {
  it("computes the active window", () => {
    const devices = [device({ id: "a" }), device({ id: "b", isActive: false, disabledReason: "DEVICE_DISABLED_BY_PLAN" })];
    expect(computeActiveWindow(devices)).toEqual({ active: 1, max: 3 });
    expect(isDisabledByPlan(devices[1] as CloudDevice)).toBe(true);
    expect(isDisabledByPlan(devices[0] as CloudDevice)).toBe(false);
  });
  it("sorts current first then by rank with null last", () => {
    const sorted = sortDevices(
      [device({ id: "x", activationRank: null }), device({ id: "y", activationRank: 2 }), device({ id: "me", activationRank: 3 })],
      "me",
    );
    expect(sorted.map((entry) => entry.id)).toEqual(["me", "y", "x"]);
  });
  it("validates display names", () => {
    expect(validateDisplayName("  Desk  ")).toBe("Desk");
    expect(validateDisplayName("   ")).toBeNull();
    expect(validateDisplayName("x".repeat(81))).toBeNull();
  });
});
