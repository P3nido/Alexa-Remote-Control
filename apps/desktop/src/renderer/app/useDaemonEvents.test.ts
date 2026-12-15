import { describe, expect, it } from "vitest";
import type { DaemonEvent } from "@remoterelay/shared";
import { mergeEvents } from "./useDaemonEvents.js";

const event = (id: string, timestamp: string): DaemonEvent => ({ id, timestamp, level: "info", type: "X", message: id, meta: {} });

describe("mergeEvents", () => {
  it("dedupes by id, sorts newest first and caps length", () => {
    const merged = mergeEvents(
      [event("a", "2026-01-01T00:00:01Z"), event("b", "2026-01-01T00:00:02Z")],
      [event("b", "2026-01-01T00:00:02Z"), event("c", "2026-01-01T00:00:03Z")],
      2,
    );
    expect(merged.map((item) => item.id)).toEqual(["c", "b"]);
  });
});
