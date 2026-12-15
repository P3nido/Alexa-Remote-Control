import { describe, expect, it } from "vitest";
import type { ShortcutApp } from "@remoterelay/shared";
import {
  addShortcut,
  classifySources,
  computeSourceLimit,
  nextShortcutId,
  previewSources,
  removeShortcut,
  updateShortcut,
} from "./sources.logic.js";

function shortcuts(count: number): ShortcutApp[] {
  return Array.from({ length: count }, (_, index) => ({ id: `s${index}`, name: `S${index}`, type: "app" as const, target: "x" }));
}

describe("source limits", () => {
  it("20 vs 40 limits", () => {
    expect(computeSourceLimit(shortcuts(19), 20)).toMatchObject({ count: 19, max: 20, canAdd: true, inactiveCount: 0 });
    expect(computeSourceLimit(shortcuts(20), 20).canAdd).toBe(false);
    expect(computeSourceLimit(shortcuts(20), 40).canAdd).toBe(true);
    expect(computeSourceLimit(shortcuts(40), 40).canAdd).toBe(false);
  });

  it("marks entries above the limit as inactive without a source id", () => {
    const classified = classifySources(shortcuts(23), 20);
    expect(classified.filter((entry) => !entry.active)).toHaveLength(3);
    expect(classified[0]).toMatchObject({ active: true, sourceId: 2 });
    expect(classified[19]).toMatchObject({ active: true, sourceId: 21 });
    expect(classified[20]).toMatchObject({ active: false, sourceId: null });
    expect(computeSourceLimit(shortcuts(23), 20).inactiveCount).toBe(3);
  });

  it("previews the default source plus active entries only", () => {
    const preview = previewSources(shortcuts(23), 20);
    expect(preview).toHaveLength(21);
    expect(preview[0]).toMatchObject({ sourceId: 1, locked: true });
  });
});

describe("source editing", () => {
  it("adds valid entries and rejects invalid or over-limit ones", () => {
    const added = addShortcut(shortcuts(1), 20, { name: " Web ", type: "web_url", target: " https://a.test " });
    expect(added?.[1]).toEqual({ id: "custom-2", name: "Web", type: "web_url", target: "https://a.test" });
    expect(addShortcut(shortcuts(1), 20, { name: "", type: "app", target: "x" })).toBeNull();
    expect(addShortcut(shortcuts(1), 20, { name: "A", type: "app", target: "  " })).toBeNull();
    expect(addShortcut(shortcuts(20), 20, { name: "A", type: "app", target: "x" })).toBeNull();
    expect(addShortcut(shortcuts(1), 20, { name: "None", type: "nothing", target: "ignored" })?.[1]?.target).toBe("");
  });

  it("generates unique ids", () => {
    expect(nextShortcutId([{ id: "custom-2", name: "a", type: "app", target: "x" }])).toBe("custom-3");
  });

  it("updates and removes, clearing target for type nothing", () => {
    const updated = updateShortcut(shortcuts(2), "s1", { type: "nothing" });
    expect(updated[1]).toMatchObject({ type: "nothing", target: "" });
    expect(removeShortcut(updated, "s0")).toHaveLength(1);
  });
});
