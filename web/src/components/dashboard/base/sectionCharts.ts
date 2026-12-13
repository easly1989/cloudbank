import type { BudgetReport, MonthPoint } from "../../../api/client";
import { countOverBudget } from "../attention";

// The arithmetic behind the Base dashboard's cash flow, forecast and budget
// sections, apart from the components so it can be read and tested alone.

/** A civil date ("2026-12-09", or "2026-12" for a month) written in the reader's language. */
export function civilLabel(civil: string, lang: string, opts: Intl.DateTimeFormatOptions): string {
  const full = civil.length === 7 ? `${civil}-01` : civil;
  return new Intl.DateTimeFormat(lang, { ...opts, timeZone: "UTC" }).format(
    new Date(`${full}T00:00:00Z`),
  );
}

/** The `n` months ending with today's, oldest first ("2026-01" … "2026-12" for 12 on 2026-12-13). */
export function lastMonths(today: string, n: number): string[] {
  const [y, m] = today.split("-").map(Number);
  return Array.from({ length: n }, (_, i) =>
    new Date(Date.UTC(y, m - n + i, 1)).toISOString().slice(0, 7),
  );
}

/** The months that are over, and the one still running (today's), if the series has it. */
export function splitMonths(
  points: readonly MonthPoint[],
  today: string,
): { complete: MonthPoint[]; current: MonthPoint | undefined } {
  const month = today.slice(0, 7);
  return {
    complete: points.filter((p) => p.month < month),
    current: points.find((p) => p.month === month),
  };
}

/** How far through its month `today` is, 0 to 1 (the 1st is 1 day of ~30). */
export function monthElapsed(today: string): number {
  const [y, m, d] = today.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Math.min(1, Math.max(0, d / days));
}

export interface BudgetLine {
  name: string;
  spent: number;
  planned: number;
  /** spent / planned, 0 to anything (over 1 is over budget). */
  used: number;
}

export interface BudgetSummary {
  spent: number;
  planned: number;
  over: number;
  /** The most used budget lines. */
  top: BudgetLine[];
  /** Spending in categories with no budget. */
  outside: { names: string[]; total: number };
}

/** The month's budget in the terms the section shows: magnitudes, not signed. */
export function summariseBudget(report: BudgetReport, topCount = 3): BudgetSummary {
  const lines: BudgetLine[] = report.rows
    .filter((r) => !r.isIncome && r.budgeted && r.budget < 0)
    .map((r) => ({
      name: r.name,
      spent: -r.actual,
      planned: -r.budget,
      used: r.actual / r.budget,
    }))
    .sort((a, b) => b.used - a.used);
  const unbudgeted = report.rows
    .filter((r) => !r.isIncome && !r.budgeted && r.actual < 0)
    .sort((a, b) => a.actual - b.actual);
  return {
    spent: -report.totalActual,
    planned: -report.totalBudget,
    over: countOverBudget(report.rows),
    top: lines.slice(0, topCount),
    outside: {
      names: unbudgeted.map((r) => r.name),
      total: unbudgeted.reduce((s, r) => s - r.actual, 0),
    },
  };
}
