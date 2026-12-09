import type { Schedule } from "../../../api/client";

export const SPARK_HEIGHT = 28;

/**
 * The points of a sparkline `width` wide and 28 high: the series spread over
 * the width, its range over the height, 2 px of margin so the stroke and the
 * end dot are not cut. A flat series sits in the middle.
 */
export function sparklinePoints(
  values: number[],
  width: number,
): { points: string; end: { x: number; y: number } } | null {
  if (values.length === 0) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const x = (i: number) =>
    values.length === 1 ? width - 2 : 2 + (i * (width - 4)) / (values.length - 1);
  const y = (v: number) =>
    max === min
      ? SPARK_HEIGHT / 2
      : SPARK_HEIGHT - 2 - ((v - min) / (max - min)) * (SPARK_HEIGHT - 4);
  const pts = values.map((v, i) => ({ x: x(i), y: y(v) }));
  return {
    points: pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" "),
    end: pts[pts.length - 1],
  };
}

/** "30 nov": the day and the short month, in the reader's language. */
export function shortDay(iso: string, lang: string): string {
  if (iso.length < 10) return iso;
  return new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString(lang, {
    day: "numeric",
    month: "short",
  });
}

/**
 * The next `limit` occurrences, soonest first, so the overdue ones lead: every
 * schedule that still has occurrences left (remaining 0 is exhausted).
 */
export function nextOccurrences(schedules: Schedule[], limit: number): Schedule[] {
  return schedules
    .filter((s) => s.remaining !== 0)
    .sort((a, b) => a.nextDue.localeCompare(b.nextDue))
    .slice(0, limit);
}
