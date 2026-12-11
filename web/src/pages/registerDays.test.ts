import { describe, expect, it } from "vitest";

import { dayBefore, dayTitle, startsDay } from "./registerDays";

const rows = [{ date: "2026-12-10" }, { date: "2026-12-09" }, { date: "2026-12-09" }];
// Ledger indices 0-2 loaded at 0-2, then 3 still loading, then 4 at 3.
const withGap = [...rows, { date: "2026-12-09" }];
const at = new Map([
  [0, 0],
  [1, 1],
  [2, 2],
  [4, 3],
]);

describe("startsDay", () => {
  it("starts a day at the top and where the date changes", () => {
    expect([0, 1, 2].map((i) => startsDay(i, at, rows, true))).toEqual([true, true, false]);
  });
  it("starts one under a row still loading, and none on a placeholder", () => {
    expect(startsDay(4, at, withGap, true)).toBe(true);
    expect(startsDay(3, at, withGap, true)).toBe(false);
  });
  it("never groups a ledger sorted by something else", () => {
    expect(startsDay(0, at, rows, false)).toBe(false);
  });
});

describe("dayTitle", () => {
  const t = (key: string, o: { date: string }) => `${key}|${o.date}`;
  const iso = (s: string) => s;
  it("leads with Today and Yesterday, then the weekday and the date", () => {
    expect(dayTitle("2026-12-10", "2026-12-10", "en", iso, t)).toBe(
      "register.dayToday|Thu 2026-12-10",
    );
    expect(dayTitle("2026-12-09", "2026-12-10", "en", iso, t)).toBe(
      "register.dayYesterday|Wed 2026-12-09",
    );
    expect(dayTitle("2026-12-08", "2026-12-10", "en", iso, t)).toBe("Tue 2026-12-08");
  });
  it("finds yesterday across a month and a year", () => {
    expect(dayBefore("2026-03-01")).toBe("2026-02-28");
    expect(dayBefore("2027-01-01")).toBe("2026-12-31");
  });
});
