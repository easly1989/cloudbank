// The phone's register (#921, the #824 mockup) groups its rows under a header
// per day. The ledger comes in pages (#845), so a row's neighbour may not be
// loaded yet: the header is drawn inside the row that starts its day, which
// keeps every index of the list the ledger's own index.

/** A row as the grouping needs it. */
type Dated = { date: string };

/**
 * Whether the row at ledger `index` starts a day: the first row, a row whose
 * neighbour above has another date, or one whose neighbour is still loading
 * (it may turn out to share the date, and the header then goes). Only in date
 * order: sorted by amount or payee, days do not follow one another.
 */
export function startsDay(
  index: number,
  at: Map<number, number>,
  rows: readonly Dated[],
  grouped: boolean,
): boolean {
  if (!grouped) return false;
  const row = rows[at.get(index) ?? -1];
  if (!row) return false;
  if (index === 0) return true;
  const above = rows[at.get(index - 1) ?? -1];
  return !above || above.date !== row.date;
}

/** The day before `iso`, a civil date (no timezone math). */
export function dayBefore(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const prev = new Date(Date.UTC(y, m - 1, d - 1));
  return prev.toISOString().slice(0, 10);
}

/**
 * A day header's words: the weekday and the date in the reader's format, led
 * by "Today" or "Yesterday" when it is one of those.
 */
export function dayTitle(
  iso: string,
  today: string,
  lang: string,
  fmtDate: (iso: string) => string,
  t: (key: string, o: { date: string }) => string,
): string {
  const [y, m, d] = iso.split("-").map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(lang, {
    weekday: "short",
    timeZone: "UTC",
  });
  const date = `${weekday} ${fmtDate(iso)}`;
  if (iso === today) return t("register.dayToday", { date });
  if (iso === dayBefore(today)) return t("register.dayYesterday", { date });
  return date;
}
