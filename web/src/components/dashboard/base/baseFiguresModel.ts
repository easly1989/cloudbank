import type { Bill, BudgetReport, MonthPoint } from "../../../api/client";

// The sums behind the four figures at the head of the Base dashboard (#814),
// kept apart from the component so the rules can be tested on their own.

/** YYYY-MM of a civil date. */
export const monthOf = (civil: string) => civil.slice(0, 7);

/** The month before the one a civil date is in, as YYYY-MM. */
export function previousMonth(civil: string): string {
  const y = Number(civil.slice(0, 4));
  const m = Number(civil.slice(5, 7));
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/**
 * What the month so far has spent, and what the whole month before it did
 * (null when the series has no point for it). The series is monthly, so the
 * month before is compared whole, not up to the same day.
 */
export function spentComparison(
  points: readonly MonthPoint[],
  today: string,
): { spent: number; previous: number | null } {
  const now = points.find((p) => p.month === monthOf(today));
  const before = points.find((p) => p.month === previousMonth(today));
  return { spent: now?.expense ?? 0, previous: before ? before.expense : null };
}

/**
 * What is left of this month's budget: the plan, less what has gone and what
 * is entered but dated later (the Budget page's "Left"). Null with no budget.
 */
export function budgetLeft(
  report: BudgetReport | undefined,
): { plan: number; left: number } | null {
  if (!report) return null;
  const plan = -report.totalBudget;
  if (plan <= 0) return null;
  return { plan, left: plan + report.totalActual };
}

/**
 * The payments still to make this month, overdue ones included: the bills whose
 * next due date falls on or before the month's end, in the base currency, and
 * how many of them are late.
 */
export function dueThisMonth(
  bills: readonly Bill[],
  today: string,
): { total: number; count: number; late: number } {
  const month = monthOf(today);
  let total = 0;
  let count = 0;
  let late = 0;
  for (const b of bills) {
    if (monthOf(b.dueDate) > month) continue;
    total += Math.abs(b.baseAmount);
    count++;
    if (b.state === "overdue") late++;
  }
  return { total, count, late };
}
