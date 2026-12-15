import { describe, expect, it } from "vitest";
import type { CaptureDevice } from "@remoterelay/shared";
import { buildDeviceOptions } from "./camera.logic.js";

const devices: CaptureDevice[] = [
  { id: "cam1", label: "Front", kind: "video", isDefault: true },
  { id: "mic1", label: "Mic", kind: "audio", isDefault: true },
  { id: "cam1", label: "dup", kind: "video", isDefault: false },
  { id: "scr1", label: "", kind: "screen", isDefault: true },
];

describe("buildDeviceOptions", () => {
  it("filters by kind, dedupes and starts with default", () => {
    expect(buildDeviceOptions(devices, "video", "default")).toEqual([
      { id: "default", label: "default" },
      { id: "cam1", label: "Front" },
    ]);
  });
  it("falls back to the id as label and keeps unknown selections", () => {
    expect(buildDeviceOptions(devices, "screen", "gone").map((option) => option.id)).toEqual(["default", "scr1", "gone"]);
    expect(buildDeviceOptions(devices, "screen", "")[1]?.label).toBe("scr1");
  });
});
