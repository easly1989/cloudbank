import { describe, expect, it } from "vitest";

import type { BudgetReport } from "../../../api/client";
import { lastMonths, monthElapsed, splitMonths, summariseBudget } from "./sectionCharts";

describe("lastMonths", () => {
  it("counts back across a year, ending with today's month", () => {
    expect(lastMonths("2026-02-28", 3)).toEqual(["2025-12", "2026-01", "2026-02"]);
    expect(lastMonths("2026-12-13", 12)[0]).toBe("2026-01");
  });
});

describe("splitMonths", () => {
  it("separates the running month", () => {
    const pts = [
      { month: "2026-10", income: 1, expense: 1 },
      { month: "2026-12", income: 0, expense: 5 },
    ];
    const r = splitMonths(pts, "2026-12-09");
    expect(r.complete).toHaveLength(1);
    expect(r.current?.expense).toBe(5);
  });
});

describe("monthElapsed", () => {
  it("is the share of the month gone", () => {
    expect(monthElapsed("2026-12-31")).toBe(1);
    expect(monthElapsed("2026-02-14")).toBeCloseTo(0.5);
  });
});

describe("summariseBudget", () => {
  it("counts spending lines, over ones, and what is outside the budget", () => {
    const row = (name: string, budget: number, actual: number, budgeted = true) => ({
      categoryId: 1,
      name,
      isIncome: false,
      budgeted,
      budget,
      actual,
      coming: 0,
      oncePerMonth: false,
    });
    const report = {
      rows: [row("A", -1000, -1500), row("B", -1000, -200), row("C", 0, -700, false)],
      totalBudget: -2000,
      totalActual: -1700,
    } as BudgetReport;
    const s = summariseBudget(report);
    expect(s).toMatchObject({ spent: 1700, planned: 2000, over: 1 });
    expect(s.top.map((l) => l.name)).toEqual(["A", "B"]);
    expect(s.outside).toEqual({ names: ["C"], total: 700 });
  });
});
