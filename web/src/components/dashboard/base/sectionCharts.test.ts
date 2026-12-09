import { describe, expect, it } from "vitest";

import type { BudgetReport } from "../../../api/client";
import { monthElapsed, niceTicks, splitMonths, stepLine, summariseBudget } from "./sectionCharts";

describe("niceTicks", () => {
  it("ends on a round number above the max", () => {
    expect(niceTicks(250000)).toEqual({ ticks: [0, 100000, 200000, 300000], top: 300000 });
    expect(niceTicks(260000).top).toBe(300000);
    expect(niceTicks(0).ticks).toEqual([0]);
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

describe("stepLine", () => {
  it("holds each balance until the next day and finds the lowest", () => {
    const l = stepLine([10, 4, 8], 100, 0, 10);
    expect(l.lowest).toBe(1);
    expect(l.path).toBe("M0.0,0.0 H50.0 V10.0 H100.0 V3.3");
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
