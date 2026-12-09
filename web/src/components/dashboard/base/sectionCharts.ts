import type { BudgetReport, MonthPoint } from "../../../api/client";
import { countOverBudget } from "../attention";

// The arithmetic behind the Base dashboard's cash flow, forecast and budget
// sections, apart from the components so it can be read and tested alone.

/**
 * Gridline values for a bar chart that ends on a round number: `intervals`
 * equal steps from 0, the step being 1, 2, 2.5 or 5 times a power of ten (in
 * minor units), the smallest whose top reaches `max`.
 */
export function niceTicks(max: number, intervals = 3): { ticks: number[]; top: number } {
  if (!(max > 0)) return { ticks: [0], top: 0 };
  const raw = max / intervals;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? 10 * pow;
  const safe = Math.max(1, Math.round(step));
  return {
    ticks: Array.from({ length: intervals + 1 }, (_, i) => i * safe),
    top: intervals * safe,
  };
}

/** A civil date ("2026-12-09", or "2026-12" for a month) written in the reader's language. */
export function civilLabel(civil: string, lang: string, opts: Intl.DateTimeFormatOptions): string {
  const full = civil.length === 7 ? `${civil}-01` : civil;
  return new Intl.DateTimeFormat(lang, { ...opts, timeZone: "UTC" }).format(
    new Date(`${full}T00:00:00Z`),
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

/** A step line through daily balances: each balance holds until the next day. */
export function stepLine(
  values: readonly number[],
  width: number,
  top: number,
  bottom: number,
): { path: string; xs: number[]; ys: number[]; lowest: number } {
  const n = values.length;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo;
  const ys = values.map((v) =>
    span === 0 ? (top + bottom) / 2 : bottom - ((v - lo) / span) * (bottom - top),
  );
  const xs = values.map((_, i) => (n <= 1 ? 0 : (i / (n - 1)) * width));
  let path = `M${xs[0].toFixed(1)},${ys[0].toFixed(1)}`;
  for (let i = 1; i < n; i++) {
    path += ` H${xs[i].toFixed(1)} V${ys[i].toFixed(1)}`;
  }
  return { path, xs, ys, lowest: values.indexOf(lo) };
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
