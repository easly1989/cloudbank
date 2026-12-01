import type { RegisterRow } from "../api/client";

type Part = "y" | "m" | "d";

// Sample date whose three numbers differ, so a formatted copy shows the order.
export const DATE_SAMPLE = "2031-12-25";
const PART_OF: Record<string, Part> = { "2031": "y", "12": "m", "25": "d" };

// Text that is only a figure: digits and separators, around a sign or currency
// symbol at most. A word or a date's other numbers make it not an amount.
const AMOUNT_TEXT = /^[^\p{L}\p{N}]*\d[\d.,\s]*[^\p{L}\p{N}]*$/u;

/** The civil date a whole typed date names, as YYYY-MM-DD, or null. */
export function parseTypedDate(text: string, sample: string): string | null {
  const nums = text.trim().match(/^(\d{1,4})\D+(\d{1,2})\D+(\d{1,4})$/);
  if (!nums) return null;
  let order: Part[] = ["y", "m", "d"];
  if (nums[1].length !== 4) {
    // The reader's own format: its numbers in the order it writes them.
    const own = (sample.match(/\d+/g) ?? []).map((n) => PART_OF[n]);
    if (own.length !== 3 || own.some((p) => !p)) return null;
    order = own;
  }
  const v = {} as Record<Part, string>;
  order.forEach((p, i) => (v[p] = nums[i + 1]));
  if (v.y.length !== 4) return null;
  const [y, m, d] = [Number(v.y), Number(v.m), Number(v.d)];
  const day = new Date(Date.UTC(y, m - 1, d));
  if (day.getUTCFullYear() !== y || day.getUTCMonth() !== m - 1 || day.getUTCDate() !== d) {
    return null;
  }
  return `${v.y}-${v.m.padStart(2, "0")}-${v.d.padStart(2, "0")}`;
}

/**
 * The register-window queries a typed search asks for (#855): the text search,
 * plus the rows at the amount it reads as (either sign) and those of the day
 * it reads as. Before the paged register, the picker filtered on its label,
 * which holds both.
 */
export function searchQueries(
  text: string,
  parseAmount: (s: string) => number | null,
  dateSample: string,
): string[] {
  if (text === "") return [""];
  const out = [new URLSearchParams({ q: text }).toString()];
  const day = parseTypedDate(text, dateSample);
  // A date with dots is not also an amount, and a figure too long for the
  // server's whole numbers is no amount at all.
  const amount = !day && AMOUNT_TEXT.test(text) ? parseAmount(text) : null;
  if (amount != null && Number.isSafeInteger(amount)) {
    for (const a of new Set([Math.abs(amount), -Math.abs(amount)])) {
      out.push(new URLSearchParams({ amountMin: String(a), amountMax: String(a) }).toString());
    }
  }
  if (day) out.push(new URLSearchParams({ from: day, to: day }).toString());
  return out;
}

/** The windows' rows, newest first, each once, at most `limit`. */
export function mergeWindows(windows: RegisterRow[][], limit: number): RegisterRow[] {
  const byId = new Map(windows.flat().map((r) => [r.id, r]));
  return [...byId.values()]
    .sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1))
    .slice(0, limit);
}
