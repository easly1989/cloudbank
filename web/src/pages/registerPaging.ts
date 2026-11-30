// The register in pages (#845). The register used to fetch the whole account
// and filter, search and sort it in the browser: 19 MB for 57k rows. Paged, it
// asks for the pages on screen plus a margin, with the filters and the sort
// sent to the server (#844), and the ledger is as long as the server's total.
// A row whose page has not arrived yet is a placeholder.
import { useDebouncedValue } from "@mantine/hooks";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { getRegisterWindow, type RegisterRow, type RegisterWindow } from "../api/client";
import { toCivilDate } from "../civilDate";
import { dateBounds, isSortable, type Filters, type RegisterSort } from "./registerFilterModel";

/**
 * Whether the register asks for pages. Off until the last slice of #829 (#849)
 * turns it on, so main never ships a register that lost a feature on the way;
 * `localStorage["cb.pagedRegister"] = "1"` turns it on in one browser to try it.
 */
export function pagedRegister(): boolean {
  try {
    return localStorage.getItem("cb.pagedRegister") === "1";
  } catch {
    return false;
  }
}

/** Rows per page. */
export const PAGE_SIZE = 200;

// The server refuses a longer search (#844); counted in characters, as it counts.
const MAX_TEXT = 200;

/**
 * The filters as the server reads them. Date presets are resolved here, against
 * the reader's own calendar, and `today` goes with them: "hide future" and the
 * headline balances are about the reader's today, not the server's.
 */
export function filterParams(f: Filters, now = new Date()): URLSearchParams {
  const p = new URLSearchParams();
  p.set("today", toCivilDate(now));
  const { from, to } = dateBounds(f, now);
  if (from) p.set("from", from);
  if (to) p.set("to", to);
  if (f.status !== null) p.set("status", String(f.status));
  if (f.payeeId !== null) p.set("payeeId", String(f.payeeId));
  if (f.categoryId !== null) p.set("categoryId", String(f.categoryId));
  for (const tag of f.tags) p.append("tag", tag);
  if (f.amountMin !== null) p.set("amountMin", String(f.amountMin));
  if (f.amountMax !== null) p.set("amountMax", String(f.amountMax));
  const text = [...f.text.trim()].slice(0, MAX_TEXT).join("");
  if (text) p.set("q", text);
  if (f.hideFuture) p.set("hideFuture", "true");
  if (f.transfers !== "all") p.set("transfers", f.transfers);
  if (f.noFlags) p.set("noFlags", "true");
  if (f.uncategorised) p.set("uncategorised", "true");
  return p;
}

/** The sort as the server reads it; none is the register's own order, newest first. */
export function sortParams(sort: RegisterSort | null): URLSearchParams {
  const p = new URLSearchParams();
  if (sort && isSortable(sort.id)) {
    p.set("sort", sort.id);
    if (sort.desc) p.set("desc", "true");
  }
  return p;
}

/**
 * The pages to ask for while rows `start` to `end` are on screen: those the
 * rows touch, and one page's worth of rows either side, so scrolling on finds
 * its rows already there. Only the pages on screen poll. Before the total is
 * known, only the first page.
 */
export function pagesFor(
  start: number,
  end: number,
  total: number | null,
  size = PAGE_SIZE,
): { pages: number[]; onScreen: Set<number> } {
  const last = total ? Math.ceil(total / size) - 1 : 0;
  const clamp = (i: number) => Math.min(Math.max(i, 0), last);
  const span = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i);
  return {
    pages: span(clamp(Math.floor((start - size) / size)), clamp(Math.floor((end + size) / size))),
    onScreen: new Set(span(clamp(Math.floor(start / size)), clamp(Math.floor(end / size)))),
  };
}

/** The loaded rows of the ledger, and where each one sits in it. */
export interface LoadedRows {
  /** The loaded rows, in the order of the ledger. */
  rows: RegisterRow[];
  /** The ledger index of each of them. */
  index: number[];
  /** Which of `rows` is at a ledger index; none for a row still loading. */
  at: Map<number, number>;
}

/**
 * The answered pages laid end to end, each at its own offset. A row that moved
 * across a page's edge since the older page was fetched shows once, from the
 * page answered last (`updatedAt`, one per window); its old slot stays a
 * placeholder until that page is asked again.
 */
export function loadedRows(windows: RegisterWindow[], updatedAt: number[] = []): LoadedRows {
  const out: LoadedRows = { rows: [], index: [], at: new Map() };
  const from = new Map<number, number>();
  windows.forEach((w, i) =>
    w.rows.forEach((r) => {
      const j = from.get(r.id);
      if (j === undefined || (updatedAt[i] ?? 0) > (updatedAt[j] ?? 0)) from.set(r.id, i);
    }),
  );
  windows.forEach((w, i) =>
    w.rows.forEach((r, k) => {
      if (from.get(r.id) !== i) return;
      out.at.set(w.offset + k, out.rows.length);
      out.index.push(w.offset + k);
      out.rows.push(r);
    }),
  );
  return out;
}

/** What the paged ledger needs to draw itself (RegisterTable's `paged`). */
export interface PagedLedger extends Omit<LoadedRows, "rows"> {
  /** How many rows the filters keep: the ledger's length. */
  total: number;
  /** Changes with the account, the filters and the sort: the ledger starts again. */
  key: string;
  /** The rows on screen, so the pages under them are asked for. */
  onRange: (start: number, end: number) => void;
}

// Module-level, so useQueries only combines again when an answer changes. The
// newest answer speaks for the ledger (its length, the notice, the figures):
// the margin pages do not poll, so the first page asked for can be stale.
const combine = (results: UseQueryResult<RegisterWindow>[]) => {
  let head: RegisterWindow | undefined;
  let at = -1;
  for (const r of results)
    if (r.data && r.dataUpdatedAt > at) {
      head = r.data;
      at = r.dataUpdatedAt;
    }
  const done = results.filter((r) => r.data);
  return {
    head,
    ...loadedRows(
      done.map((r) => r.data!),
      done.map((r) => r.dataUpdatedAt),
    ),
  };
};

/**
 * The pages of the register under `range`, as TanStack queries keyed
 * ["register", walletId, accountId, filters, sort, "page", n]: under the
 * register's prefix, so everything that refreshes the register refreshes them.
 * A page off screen keeps its cache but has no observer, so it neither polls
 * nor refetches until it is back.
 */
export function useRegisterPages({
  walletId,
  accountId,
  filters,
  sort,
  range,
  enabled,
}: {
  walletId: number;
  accountId: string | null;
  filters: Filters;
  sort: RegisterSort | null;
  range: { start: number; end: number };
  enabled: boolean;
}) {
  // Typing a search is one request when the typing stops, not one per key; a
  // scrollbar dragged across the ledger asks for where it stops, not for every
  // page it passes.
  // An emptied search is taken at once, with the filters cleared beside it.
  const [typed] = useDebouncedValue(filters.text, 250);
  const text = filters.text.trim() ? typed : "";
  // The key is the request itself, today and resolved dates included, so the
  // two cannot drift and a preset moves on at midnight.
  const filtersKey = filterParams({ ...filters, text }).toString();
  const sortKey = sortParams(sort).toString();
  const query = `${filtersKey}&${sortKey}`;
  const key = `${accountId}|${filtersKey}|${sortKey}`;
  // The range goes with the ledger it was read from: a new one starts at its
  // first page (RegisterTable scrolls it to the top), not at the old rows: the
  // range read under the last key counts as the top until the ledger reports.
  const [keyed, setKeyed] = useState({ key, range });
  if (keyed.key !== key) setKeyed({ key, range });
  const top = keyed.key === key && keyed.range === range;
  const start = top ? 0 : range.start;
  const end = top ? 0 : range.end;
  const [settled] = useDebouncedValue(
    useMemo(() => ({ key, start, end }), [key, start, end]),
    100,
  );
  const fresh = settled.key === key;

  // The last answer for this account: while a new filter's first page is on
  // its way, the ledger keeps its length and the figures stay up.
  const [last, setLast] = useState<{ accountId: string | null; page: RegisterWindow } | null>(null);
  const kept = last?.accountId === accountId ? last.page : undefined;
  const { pages, onScreen } = fresh
    ? pagesFor(settled.start, settled.end, kept?.total ?? null)
    : pagesFor(0, 0, null);
  const loaded = useQueries({
    queries: enabled
      ? pages.map((n) => ({
          queryKey: ["register", walletId, accountId, filtersKey, sortKey, "page", n],
          queryFn: () =>
            getRegisterWindow(walletId, Number(accountId), n * PAGE_SIZE, PAGE_SIZE, query),
          // Only the pages on screen poll (queryClient.ts polls every live
          // query with an observer, and the margin has one too).
          // Spread rather than `undefined`, which would also turn the default off.
          ...(onScreen.has(n) ? {} : { refetchInterval: false as const }),
        }))
      : [],
    combine,
  });
  if (loaded.head && last?.page !== loaded.head) setLast({ accountId, page: loaded.head });
  const shown = loaded.head ?? kept;
  return {
    ...loaded,
    total: shown?.total ?? 0,
    summary: shown?.summary,
    // Only from an answer to these filters: an old one would name the wrong rows.
    hiddenNewer: loaded.head?.hiddenNewer ?? 0,
    answered: loaded.head != null,
    key,
  };
}
