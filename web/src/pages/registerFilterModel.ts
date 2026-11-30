// Pure, URL-serializable filter model for the register. The server applies the
// filters (AND) and the sort to each page (#844, registerPaging.ts); the running
// balance on each row is always the whole account's.
import { toCivilDate } from "../civilDate";

// Civil date of a local calendar day — never via toISOString(), which is UTC.
const iso = toCivilDate;

export type DatePreset =
  "all" | "thisMonth" | "thisQuarter" | "thisHalf" | "thisYear" | "last30" | "last90" | "custom";

// Quick filter for transfer legs: show everything, only transfers, or hide them.
export type TransferFilter = "all" | "only" | "none";

export interface Filters {
  preset: DatePreset;
  from: string; // custom range (YYYY-MM-DD)
  to: string;
  status: number | null;
  payeeId: number | null;
  categoryId: number | null; // includes child categories
  tags: string[];
  amountMin: number | null; // minor units, signed
  amountMax: number | null;
  text: string; // matches memo/info/payee/category
  hideFuture: boolean; // hide rows dated after today
  transfers: TransferFilter; // all | only transfers | exclude transfers
  noFlags: boolean; // keep only unflagged rows (status === 0)
  uncategorised: boolean; // keep only rows with no category (e.g. just-imported)
}

export const emptyFilters: Filters = {
  preset: "all",
  from: "",
  to: "",
  status: null,
  payeeId: null,
  categoryId: null,
  tags: [],
  amountMin: null,
  amountMax: null,
  text: "",
  hideFuture: false,
  transfers: "all",
  noFlags: false,
  uncategorised: false,
};

// dateBounds resolves a preset (or custom range) to inclusive YYYY-MM-DD bounds.
export function dateBounds(f: Filters, now = new Date()): { from?: string; to?: string } {
  const y = now.getFullYear();
  const m = now.getMonth();
  switch (f.preset) {
    case "thisMonth":
      return { from: iso(new Date(y, m, 1)), to: iso(new Date(y, m + 1, 0)) };
    case "thisQuarter": {
      const q = Math.floor(m / 3) * 3;
      return { from: iso(new Date(y, q, 1)), to: iso(new Date(y, q + 3, 0)) };
    }
    case "thisHalf": {
      // Calendar halves: January to June, July to December.
      const h = m < 6 ? 0 : 6;
      return { from: iso(new Date(y, h, 1)), to: iso(new Date(y, h + 6, 0)) };
    }
    case "thisYear":
      return { from: iso(new Date(y, 0, 1)), to: iso(new Date(y, 11, 31)) };
    case "last30":
      return { from: iso(new Date(y, m, now.getDate() - 29)), to: iso(now) };
    case "last90":
      return { from: iso(new Date(y, m, now.getDate() - 89)), to: iso(now) };
    case "custom":
      return { from: f.from || undefined, to: f.to || undefined };
    default:
      return {};
  }
}

// activeFilterCount counts how many distinct filter facets are set (each of the
// switches/inputs contributes at most one). Used for the collapsed "N active"
// badge and, via isActive, to gate the Clear button.
export function activeFilterCount(f: Filters): number {
  let n = 0;
  if (f.preset !== "all") n++;
  if (f.status !== null) n++;
  if (f.payeeId !== null) n++;
  if (f.categoryId !== null) n++;
  if (f.tags.length > 0) n++;
  if (f.amountMin !== null) n++;
  if (f.amountMax !== null) n++;
  if (f.text.trim() !== "") n++;
  if (f.hideFuture) n++;
  if (f.transfers !== "all") n++;
  if (f.noFlags) n++;
  if (f.uncategorised) n++;
  return n;
}

/**
 * One active filter, named well enough to put on a chip.
 *
 * `labelKey` and `value` are kept apart so the caller translates: the model
 * knows which facets are on and what they are set to, and nothing about words.
 * `clear` returns the filters with that one facet back at its default, so
 * removing a chip is exactly as precise as it looks.
 */
export interface ActiveFilter {
  id: string;
  labelKey: string;
  /** Already-resolved text, when the facet carries one (a search term, a tag). */
  value?: string;
  clear: (f: Filters) => Filters;
}

/**
 * The filters currently narrowing the register, in the order they are shown.
 *
 * A count told the reader that three filters were on without saying which, so
 * the only way to find out was to open the panel and read every control. A row
 * of chips says what is hiding rows, and lets one of them go without disturbing
 * the others.
 */
export function activeFilters(f: Filters): ActiveFilter[] {
  const out: ActiveFilter[] = [];
  const add = (id: string, labelKey: string, clear: (x: Filters) => Filters, value?: string) =>
    out.push({ id, labelKey, value, clear });

  if (f.preset !== "all")
    add("preset", `filters.presets.${f.preset}`, (x) => ({
      ...x,
      preset: "all",
      from: "",
      to: "",
    }));
  if (f.text.trim() !== "")
    add("text", "filters.chip.text", (x) => ({ ...x, text: "" }), f.text.trim());
  if (f.status !== null) add("status", "filters.chip.status", (x) => ({ ...x, status: null }));
  if (f.payeeId !== null) add("payee", "filters.chip.payee", (x) => ({ ...x, payeeId: null }));
  if (f.categoryId !== null)
    add("category", "filters.chip.category", (x) => ({ ...x, categoryId: null }));
  if (f.tags.length > 0)
    add("tags", "filters.chip.tags", (x) => ({ ...x, tags: [] }), f.tags.join(", "));
  if (f.amountMin !== null)
    add("amountMin", "filters.chip.amountMin", (x) => ({ ...x, amountMin: null }));
  if (f.amountMax !== null)
    add("amountMax", "filters.chip.amountMax", (x) => ({ ...x, amountMax: null }));
  if (f.hideFuture)
    add("hideFuture", "filters.chip.hideFuture", (x) => ({ ...x, hideFuture: false }));
  if (f.transfers !== "all")
    add("transfers", `filters.chip.transfers.${f.transfers}`, (x) => ({ ...x, transfers: "all" }));
  if (f.noFlags) add("noFlags", "filters.chip.noFlags", (x) => ({ ...x, noFlags: false }));
  if (f.uncategorised)
    add("uncategorised", "filters.chip.uncategorised", (x) => ({ ...x, uncategorised: false }));
  return out;
}

export function isActive(f: Filters): boolean {
  return activeFilterCount(f) > 0;
}

/** Which column the register is sorted by, and in which direction. */
export interface RegisterSort {
  id: string;
  desc: boolean;
}

/**
 * The columns that can be sorted. The server sorts (#844): the running balance
 * stays attached to its own row rather than being recomputed, and rows with
 * equal values stay newest first.
 */
const SORTABLE = new Set([
  "date",
  "payee",
  "category",
  "note",
  "status",
  "amount",
  "runningBalance",
]);

export const isSortable = (columnId: string): boolean => SORTABLE.has(columnId);

// --- URL (de)serialization: only non-default keys are written. ---

export function parseFilters(p: URLSearchParams): Filters {
  const num = (k: string) => (p.has(k) ? Number(p.get(k)) : null);
  return {
    preset: (p.get("dp") as DatePreset) || "all",
    from: p.get("df") ?? "",
    to: p.get("dt") ?? "",
    status: num("st"),
    payeeId: num("pe"),
    categoryId: num("cat"),
    tags: p.get("tg") ? p.get("tg")!.split(",").filter(Boolean) : [],
    amountMin: num("amin"),
    amountMax: num("amax"),
    text: p.get("q") ?? "",
    hideFuture: p.get("hf") === "1",
    transfers: (p.get("xf") as TransferFilter) || "all",
    noFlags: p.get("nf") === "1",
    uncategorised: p.get("unc") === "1",
  };
}

// The query-string keys the filters own; parseFilters and filtersToParams read
// and write these and no others.
const FILTER_KEYS = [
  "dp",
  "df",
  "dt",
  "st",
  "pe",
  "cat",
  "tg",
  "amin",
  "amax",
  "q",
  "hf",
  "xf",
  "nf",
  "unc",
];

/**
 * The address with its filters replaced by `filters` and everything else kept:
 * the account, ?txn=, ?new=1. Replacing the whole query string dropped them,
 * and restoring the saved filters shut the entry sheet ?new=1 had opened (#624).
 */
export function withFilters(
  current: URLSearchParams,
  filters: Record<string, string> | URLSearchParams,
): URLSearchParams {
  const next = new URLSearchParams(current);
  for (const k of FILTER_KEYS) next.delete(k);
  const add = filters instanceof URLSearchParams ? filters : new URLSearchParams(filters);
  for (const [k, v] of add) if (FILTER_KEYS.includes(k)) next.set(k, v);
  return next;
}

/** Where the register keeps a wallet's last filters, so coming back restores them. */
export const savedFiltersKey = (walletId: number) => `cb.reg.filters.${walletId}`;

/**
 * The filters the register restores on arrival: the wallet's last ones, unless
 * the address carries filters of its own or names one row (?txn=), which saved
 * filters could hide. Null when there is nothing to restore.
 */
export function savedFilters(search: URLSearchParams, walletId: number): URLSearchParams | null {
  if (isActive(parseFilters(search)) || search.has("txn")) return null;
  try {
    const saved = new URLSearchParams(localStorage.getItem(savedFiltersKey(walletId)) ?? "");
    return [...saved.keys()].length > 0 ? saved : null;
  } catch {
    return null; // storage unavailable: the address still carries the filters
  }
}

export function filtersToParams(f: Filters): Record<string, string> {
  const out: Record<string, string> = {};
  if (f.preset !== "all") out.dp = f.preset;
  if (f.preset === "custom") {
    if (f.from) out.df = f.from;
    if (f.to) out.dt = f.to;
  }
  if (f.status !== null) out.st = String(f.status);
  if (f.payeeId !== null) out.pe = String(f.payeeId);
  if (f.categoryId !== null) out.cat = String(f.categoryId);
  if (f.tags.length > 0) out.tg = f.tags.join(",");
  if (f.amountMin !== null) out.amin = String(f.amountMin);
  if (f.amountMax !== null) out.amax = String(f.amountMax);
  if (f.text.trim()) out.q = f.text.trim();
  if (f.hideFuture) out.hf = "1";
  if (f.transfers !== "all") out.xf = f.transfers;
  if (f.noFlags) out.nf = "1";
  if (f.uncategorised) out.unc = "1";
  return out;
}
