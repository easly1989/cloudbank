// The register in pages (#845, on for everyone since #849). The register used
// to fetch the whole account and filter, search and sort it in the browser:
// 19 MB for 57k rows. Paged, it asks for the pages on screen plus a margin,
// with the filters and the sort sent to the server (#844), and the ledger is as
// long as the server's total. A row whose page has not arrived yet is a
// placeholder.
import { useDebouncedValue } from "@mantine/hooks";
import {
  queryOptions,
  useQueries,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  getRegisterPosition,
  getRegisterSelection,
  getRegisterWindow,
  getTransactionReview,
  listAccounts,
  listCurrencies,
  listGoals,
  type Account,
  type ReconciledMark,
  type RegisterRow,
  type RegisterSelection,
  type RegisterWindow,
} from "../api/client";
import { currentWalletOf, meQuery, storedWalletId, walletsQuery } from "../bootQueries";
import { toCivilDate } from "../civilDate";
import { useToday } from "../useToday";
import {
  dateBounds,
  isSortable,
  parseFilters,
  savedFilters,
  type Filters,
  type RegisterSort,
} from "./registerFilterModel";

/** Rows per page. */
export const PAGE_SIZE = 200;

// The server refuses a longer search (#844); counted in characters, as it counts.
const MAX_TEXT = 200;

/**
 * The filters as the server reads them. Date presets are resolved here, against
 * the reader's own calendar, and `today` goes with them: "hide future" and the
 * headline balances are about the reader's today, not the server's.
 *
 * `reconciling` leaves out the reconciled rows (#1001). It is a state of the
 * page rather than a filter of the reader's, so it is never saved with them.
 */
export function filterParams(f: Filters, now = new Date(), reconciling = false): URLSearchParams {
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
  if (reconciling) p.set("hideReconciled", "true");
  return p;
}

// The server refuses a longer list.
const MAX_KEEP = 500;

/** The rows to keep whatever their status, as the server reads them: "" for none. */
export const keepParam = (ids: number[]) =>
  ids.length > 0 ? `&keep=${ids.slice(0, MAX_KEEP).join(",")}` : "";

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
 * known, the first page and its margin, asked for together rather than one
 * after the other (#849); a margin past the end answers with no rows.
 */
export function pagesFor(
  start: number,
  end: number,
  total: number | null,
  size = PAGE_SIZE,
): { pages: number[]; onScreen: Set<number> } {
  const last = total === null ? 1 : Math.max(Math.ceil(total / size) - 1, 0);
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

/**
 * The lines for hidden reconciled rows (#848) of the answered pages, by the
 * ledger index of the row each sits above. A page speaks for the lines above
 * its own rows and, if its total is the ledger's (`total`), for the one after
 * the last row; where two pages speak for one place, the one answered last.
 * A line from an older answer is only ever where its page's rows are, as the
 * rows themselves: an old last page's line after the end would otherwise sit
 * in the middle of a ledger that has grown since.
 */
export function loadedMarks(
  windows: RegisterWindow[],
  updatedAt: number[] = [],
  total: number | null = null,
): Map<number, ReconciledMark> {
  const order = windows.map((_, i) => i).sort((a, b) => (updatedAt[a] ?? 0) - (updatedAt[b] ?? 0));
  const out = new Map<number, ReconciledMark>();
  for (const i of order) {
    const w = windows[i];
    const end = w.offset + w.rows.length;
    for (const m of w.reconciledMarks ?? [])
      if ((m.before >= w.offset && m.before < end) || (m.before === end && w.total === total))
        out.set(m.before, m);
  }
  return out;
}

/** What the paged ledger needs to draw itself (RegisterTable's `paged`). */
export interface PagedLedger extends Omit<LoadedRows, "rows"> {
  /** The lines for hidden reconciled rows, by the ledger index of the row below (#848). */
  marks: Map<number, ReconciledMark>;
  /** How many rows the filters keep: the ledger's length. */
  total: number;
  /** Changes with the account, the filters and the sort: the ledger starts again. */
  key: string;
  /** The rows on screen, so the pages under them are asked for. */
  onRange: (start: number, end: number) => void;
  /**
   * The id of every row of the ledger, in its order, from the server (#846):
   * for select-all and a Shift range past the loaded rows. Null when the
   * answer failed or is for a ledger that has changed since.
   */
  everyRow: () => Promise<number[] | null>;
  /** Whether the server has answered this ledger, so `total` is its own. */
  answered: boolean;
  /**
   * Where a row sits in the ledger, from the server (#847): for a link to one
   * row whose page is not loaded. Null when the filters hide it, the row is
   * not there, or the answer is for a ledger that has changed since.
   */
  positionOf: (id: number) => Promise<number | null>;
}

/**
 * What the selection needs of a row (#846): its sum, the reconcile and the
 * merge check. A loaded row is one; a row the selection holds but that is not
 * loaded keeps what was read of it.
 */
export type Picked = Pick<
  RegisterRow,
  "accountId" | "amount" | "status" | "transferId" | "isSplit"
>;

/** The server's selection as rows, by id, in the ledger's order. */
export function selectionRows(s: RegisterSelection, accountId: number): Map<number, Picked> {
  const splits = new Set(s.splits);
  return new Map(
    s.ids.map((id, i) => [
      id,
      {
        accountId,
        amount: s.amounts[i],
        status: s.statuses[i],
        transferId: s.transfers[id] ?? null,
        isSplit: splits.has(id),
      },
    ]),
  );
}

/**
 * The reconcile's cleared balance when the rows are a few pages (#846): the
 * server's `reconciled` (initial + every reconciled amount) plus the picked
 * rows not reconciled yet. Over the whole account, that is initial + every row
 * reconciled or picked.
 */
export const pagedCleared = (picked: Pick<Picked, "amount" | "status">[], reconciled: number) =>
  picked.reduce((s, r) => (r.status === 2 ? s : s + r.amount), reconciled);

/** A Shift range: its rows, and the row it starts from, the anchor from then on. */
export interface ShiftRange {
  ids: number[];
  anchor: number;
}

/**
 * The rows a Shift range covers, from the anchor (or else `fallback`, the
 * cursor) to the row clicked, in `ids`, the ledger's order. Given `index`,
 * `ids` are the loaded rows and `index` their places in the ledger: undefined
 * when they cannot say, because the row it starts from is not loaded or a row
 * between the two is not, and the server's list of every row has to. Without
 * it, `ids` are every row, and null means neither the anchor nor the fallback
 * is among them.
 */
export function shiftRange(
  ids: number[],
  index: number[] | null,
  clicked: number,
  anchor: number | null,
  fallback: number | null,
): ShiftRange | null | undefined {
  const to = ids.indexOf(clicked);
  if (to < 0) return index ? undefined : null;
  let from = to;
  const starts = [anchor, fallback].filter((id): id is number => id != null);
  if (starts.length > 0) {
    // Loaded, a start that is not there may only be on a page not loaded.
    from = index
      ? ids.indexOf(starts[0])
      : (starts.map((id) => ids.indexOf(id)).find((i) => i >= 0) ?? -1);
    if (from < 0) return index ? undefined : null;
  }
  const [lo, hi] = from < to ? [from, to] : [to, from];
  if (index && index[hi] - index[lo] !== hi - lo) return undefined;
  return { ids: ids.slice(lo, hi + 1), anchor: ids[from] };
}

/**
 * One page of the register, keyed ["register", walletId, accountId, filters,
 * sort, "page", n]: the page asks for it, and so does the startup on the
 * register (prefetchRegister), so the two always mean the same request.
 */
export const registerPageQuery = (
  walletId: number,
  accountId: string | null,
  filtersKey: string,
  sortKey: string,
  n: number,
  keep = "",
) =>
  queryOptions({
    // `keep` is not in the key: the ledger is the same one, asked for again when
    // it changes (TransactionsPage), so it neither empties nor scrolls away.
    queryKey: ["register", walletId, accountId, filtersKey, sortKey, "page", n],
    // A minute, not five: scrolling a long ledger or typing a search leaves
    // many pages behind, and each is quick to ask for again.
    gcTime: 60_000,
    queryFn: () =>
      getRegisterWindow(
        walletId,
        Number(accountId),
        n * PAGE_SIZE,
        PAGE_SIZE,
        `${filtersKey}&${sortKey}${keep}`,
      ),
  });

// What the register's header reads besides the pages, shared with the startup.
export const accountsQuery = (walletId: number) =>
  queryOptions({ queryKey: ["accounts", walletId], queryFn: () => listAccounts(walletId) });
export const reviewQuery = (walletId: number) =>
  queryOptions({ queryKey: ["review", walletId], queryFn: () => getTransactionReview(walletId) });
export const goalsQuery = (walletId: number) =>
  queryOptions({ queryKey: ["goals", walletId], queryFn: () => listGoals(walletId) });
export const currenciesQuery = (walletId: number) =>
  queryOptions({ queryKey: ["currencies", walletId], queryFn: () => listCurrencies(walletId) });

/**
 * Whether the register opens to enter a new transaction from outside: a
 * home-screen shortcut or shared text (#702).
 */
export const arrivesToAdd = (q: URLSearchParams) =>
  q.get("new") === "1" || ["title", "text", "url"].some((k) => !!q.get(k)?.trim());

/** Whether the register opens reconciling: the accounts page's ⋯ → Reconcile (#564). */
export const arrivesToReconcile = (q: URLSearchParams) => q.get("reconcile") === "1";

/**
 * The account the register shows: the one asked for (?account=) while it is in
 * the list. Otherwise the first account, because the ?account= link named
 * something that is gone or nothing was chosen yet; or the default account, for
 * a new entry from outside, as the overview's Add transaction does.
 */
export function startAccount(
  accounts: Pick<Account, "id" | "closed">[],
  asked: string | null,
  toAdd: boolean,
  preferred: number | null | undefined,
): string | null {
  if (accounts.length === 0 || accounts.some((a) => String(a.id) === asked)) return asked;
  const useDefault = toAdd && accounts.some((a) => a.id === preferred && !a.closed);
  return String(useDefault ? preferred : accounts[0].id);
}

/**
 * Opened on the register, the app asks for its first page, the margin and what
 * to review as soon as the wallet and the account are known, instead of once
 * the page has drawn (#849). The keys are the page's own, with the account, the
 * filters and the sort resolved as the page resolves them, so it finds them
 * answered and asks for nothing twice.
 */
export async function prefetchRegister(qc: QueryClient): Promise<void> {
  const user = await qc.query(meQuery);
  if (!user) return;
  const wallet = currentWalletOf(await qc.query(walletsQuery), storedWalletId());
  if (!wallet) return;
  void qc.prefetchQuery(reviewQuery(wallet.id));
  const search = new URLSearchParams(location.search);
  const accountId = startAccount(
    await qc.query(accountsQuery(wallet.id)),
    search.get("account"),
    arrivesToAdd(search),
    user.preferences?.defaultAccountId,
  );
  if (!accountId) return;
  const filters = parseFilters(savedFilters(search, wallet.id) ?? search);
  const filtersKey = filterParams(filters, new Date(), arrivesToReconcile(search)).toString();
  const sortKey = sortParams(user.preferences?.registerSort ?? null).toString();
  for (const n of [0, 1])
    void qc.prefetchQuery(registerPageQuery(wallet.id, accountId, filtersKey, sortKey, n));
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
  const windows = done.map((r) => r.data!);
  const updatedAt = done.map((r) => r.dataUpdatedAt);
  return {
    head,
    // When it was answered: it moves on even if the answer is the same.
    readAt: at,
    ...loadedRows(windows, updatedAt),
    marks: loadedMarks(windows, updatedAt, head?.total ?? null),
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
  typing = false,
  reconciling = false,
  keep = [],
  sort,
  range,
  enabled,
}: {
  walletId: number;
  accountId: string | null;
  filters: Filters;
  /** The search is being typed, rather than one the address came with. */
  typing?: boolean;
  /** Only the rows not reconciled (#1001). */
  reconciling?: boolean;
  /** Rows the status does not hide: marked since the reconcile started. */
  keep?: number[];
  sort: RegisterSort | null;
  range: { start: number; end: number };
  enabled: boolean;
}) {
  // Typing a search is one request when the typing stops, not one per key; a
  // scrollbar dragged across the ledger asks for where it stops, not for every
  // page it passes.
  // An emptied search is taken at once, with the filters cleared beside it, and
  // so is one the address came with (a link, the browser's Back): the rows read
  // without it first would be another ledger, and lose the row landed on.
  const [typed] = useDebouncedValue(filters.text, 250);
  const text = !typing ? filters.text : filters.text.trim() ? typed : "";
  // The key is the request itself, today and resolved dates included, so the
  // two cannot drift and a preset moves on at midnight: useToday renders again
  // when the day turns.
  useToday();
  const filtersKey = filterParams({ ...filters, text }, new Date(), reconciling).toString();
  const sortKey = sortParams(sort).toString();
  const keepQuery = keepParam(keep);
  const query = `${filtersKey}&${sortKey}${keepQuery}`;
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
  // A new filter or sort asks for its first page alone until its length is
  // known (counted as empty here): a search of ten rows has no margin. Only
  // the account's first load asks for the margin with it.
  const { pages, onScreen } = fresh
    ? pagesFor(settled.start, settled.end, kept?.total ?? null)
    : pagesFor(0, 0, kept ? 0 : null);
  const loaded = useQueries({
    queries: enabled
      ? pages.map((n) => ({
          ...registerPageQuery(walletId, accountId, filtersKey, sortKey, n, keepQuery),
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

  // Every row of the ledger, asked for only when wanted (#846), with the very
  // request the pages make; an answer for a ledger that has changed is dropped.
  const live = useRef(key);
  useEffect(() => {
    live.current = key;
  }, [key]);
  const everyRow = useCallback(async () => {
    const s = await getRegisterSelection(walletId, Number(accountId), query);
    return live.current === key ? s : null;
  }, [walletId, accountId, query, key]);
  // Where one row is, with the same request (#847). A row the filters hide, or
  // one not there any more, is not landed on: nothing to say.
  const positionOf = useCallback(
    async (id: number) => {
      try {
        const { index } = await getRegisterPosition(walletId, Number(accountId), id, query);
        return live.current === key ? index : null;
      } catch {
        return null;
      }
    },
    [walletId, accountId, query, key],
  );
  return {
    ...loaded,
    total: shown?.total ?? 0,
    summary: shown?.summary,
    // Only from an answer to these filters: an old one would name the wrong rows.
    hiddenNewer: loaded.head?.hiddenNewer ?? 0,
    answered: loaded.head != null,
    key,
    everyRow,
    positionOf,
  };
}
