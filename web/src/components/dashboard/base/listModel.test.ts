import { describe, expect, it } from "vitest";

import type { Schedule } from "../../../api/client";
import { nextOccurrences } from "./listModel";

const sched = (id: number, nextDue: string, remaining?: number) =>
  ({ id, nextDue, remaining }) as Schedule;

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
