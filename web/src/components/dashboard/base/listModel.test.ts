import { describe, expect, it } from "vitest";

import type { Schedule } from "../../../api/client";
import { nextOccurrences, sparklinePoints } from "./listModel";

const sched = (id: number, nextDue: string, remaining?: number) =>
  ({ id, nextDue, remaining }) as Schedule;

describe("sparklinePoints", () => {
  it("spreads the series over the width and ends on the last value", () => {
    const s = sparklinePoints([0, 10], 120)!;
    expect(s.points).toBe("2.0,26.0 118.0,2.0");
    expect(s.end).toEqual({ x: 118, y: 2 });
  });
  it("puts a flat series in the middle and an empty one nowhere", () => {
    expect(sparklinePoints([5, 5, 5], 64)!.end.y).toBe(14);
    expect(sparklinePoints([], 64)).toBeNull();
  });
});

describe("nextOccurrences", () => {
  it("leads with the overdue, drops the exhausted and caps the list", () => {
    const out = nextOccurrences(
      [
        sched(1, "2026-12-15"),
        sched(2, "2026-11-30"),
        sched(3, "2026-12-01", 0),
        sched(4, "2026-12-05"),
      ],
      2,
    );
    expect(out.map((s) => s.id)).toEqual([2, 4]);
  });
});
