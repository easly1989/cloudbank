import type { Schedule } from "../../../api/client";

export const SPARK_HEIGHT = 28;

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
