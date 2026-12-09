import { describe, expect, it } from "vitest";

import type { Bill, BudgetReport } from "../../../api/client";
import { budgetLeft, dueThisMonth, previousMonth, spentComparison } from "./baseFiguresModel";

const bill = (dueDate: string, baseAmount: number, state: Bill["state"]) =>
  ({ dueDate, baseAmount, state }) as Bill;

describe("previousMonth", () => {
  it("wraps over the year", () => {
    expect(previousMonth("2026-01-15")).toBe("2025-12");
    expect(previousMonth("2026-12-09")).toBe("2026-11");
  });
});

describe("spentComparison", () => {
  const points = [
    { month: "2026-11", income: 0, expense: 171300 },
    { month: "2026-12", income: 0, expense: 82748 },
  ];
  it("reads this month and the whole month before", () => {
    expect(spentComparison(points, "2026-12-09")).toEqual({ spent: 82748, previous: 171300 });
  });
  it("has no previous month when the series lacks it", () => {
    expect(spentComparison(points.slice(1), "2026-12-09").previous).toBeNull();
    expect(spentComparison([], "2026-12-09")).toEqual({ spent: 0, previous: null });
  });
});

describe("budgetLeft", () => {
  it("is plan less what has gone, negative past it", () => {
    const r = { totalBudget: -79000, totalActual: -30000 } as BudgetReport;
    expect(budgetLeft(r)).toEqual({ plan: 79000, left: 49000 });
    expect(budgetLeft({ ...r, totalActual: -90000 })?.left).toBe(-11000);
  });
  it("is null with no budget", () => {
    expect(budgetLeft({ totalBudget: 0, totalActual: -5 } as BudgetReport)).toBeNull();
    expect(budgetLeft(undefined)).toBeNull();
  });
});

describe("dueThisMonth", () => {
  it("counts overdue and this month's, not later ones", () => {
    const bills = [
      bill("2026-11-30", -7800, "overdue"),
      bill("2026-12-20", -10000, "due"),
      bill("2027-01-02", -5000, "due"),
    ];
    expect(dueThisMonth(bills, "2026-12-09")).toEqual({ total: 17800, count: 2, late: 1 });
  });
});
