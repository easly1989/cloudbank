// Merging two rows into one, field by field, in the register (#786) and on Review
// (#999). Column 1 is the bank's row, the one that stays and keeps its import ref;
// for each field the reader picks which row it comes from.
import type { RegisterRow, Transaction } from "../api/client";
import { RECONCILED } from "./useReconciledRows";

/** The fields that can come from either row, in the order they are shown. */
export const MERGE_FIELDS = [
  "date",
  "payee",
  "category",
  "memo",
  "vehicle",
  "info",
  "paymentMode",
  "tags",
  "status",
  "amount",
] as const;
export type MergeField = (typeof MERGE_FIELDS)[number];
/** 0 is column 1 (the bank's row, kept), 1 is the other. */
export type Side = 0 | 1;
export type Picks = Record<MergeField, Side>;
/** What the dialog needs of a row: the register's names plus the whole record. */
export type MergeRow = Transaction & Partial<Pick<RegisterRow, "payeeName" | "categoryName">>;

// A bank's ref beats a mail's ("mail:…", #657), which beats none.
const refRank = (t: Transaction) => (!t.importRef ? 0 : t.importRef.startsWith("mail:") ? 1 : 2);

/**
 * The two rows, the bank's first: the one with a bank import ref, else a
 * mail's, else (both or neither) the older one, entered first.
 */
export function bankFirst<T extends Transaction>(a: T, b: T): [T, T] {
  const ra = refRank(a);
  const rb = refRank(b);
  if (ra !== rb) return ra > rb ? [a, b] : [b, a];
  return a.id <= b.id ? [a, b] : [b, a];
}

/** A field as compared: equal strings mean the two rows say the same. */
export function fieldKey(t: Transaction, f: MergeField): string {
  switch (f) {
    case "payee":
      return String(t.payeeId ?? "");
    case "category":
      return String(t.categoryId ?? "");
    case "memo":
      return t.memo.trim();
    case "vehicle":
      return String(t.vehicleId ?? "");
    case "info":
      return t.info.trim();
    case "paymentMode":
      return String(t.paymentMode || "");
    case "tags":
      return [...t.tags].sort().join("\n");
    default:
      return String(t[f]);
  }
}

export const sameField = (rows: [Transaction, Transaction], f: MergeField) =>
  fieldKey(rows[0], f) === fieldKey(rows[1], f);

// The fields shown only when the two rows differ: most rows have none of them. The
// server is told which row each stays from, so an older page loses none unseen.
const ASIDE: readonly MergeField[] = ["vehicle", "info", "paymentMode"];

/** The fields the window shows for these rows. */
export const shownFields = (rows: [Transaction, Transaction]) =>
  MERGE_FIELDS.filter((f) => !ASIDE.includes(f) || !sameField(rows, f));

// A fill's figures, as the server reads them (transaction.FuelToken).
const FUEL = /\b[dvp]\s*=\s*\d/i;

/**
 * The vehicle's odometer and litres are in the memo of its row: the two come from
 * one row, or a fill would be split between them.
 */
export const fuelTogether = (rows: [Transaction, Transaction]) =>
  !sameField(rows, "vehicle") &&
  !sameField(rows, "memo") &&
  rows.some((r) => r.vehicleId != null && FUEL.test(r.memo));

/** What choosing a side for a field sets. */
export const choose = (
  rows: [Transaction, Transaction],
  f: MergeField,
  side: Side,
): Partial<Picks> =>
  (f === "memo" || f === "vehicle") && fuelTogether(rows)
    ? { memo: side, vehicle: side }
    : { [f]: side };

// What a reconciliation checked, and so what a reconciled row keeps.
const CHECKED: readonly MergeField[] = ["date", "status", "amount"];

/** The only reconciled row of the two; null when neither is, or both are. */
export const reconciledSide = (rows: [Transaction, Transaction]): Side | null => {
  const [a, b] = rows.map((r) => r.status === RECONCILED);
  return a === b ? null : a ? 0 : 1;
};

/** A field that is not a choice: the reconciled row keeps its own (#999). */
export const lockedField = (rows: [Transaction, Transaction], f: MergeField) =>
  reconciledSide(rows) !== null && CHECKED.includes(f) && !sameField(rows, f);

const CLEARED = 1;

// The words of a row: what a person may have filled in.
const WORDS = ["payee", "category", "memo", "tags"] as const;
const FILLED_IN = [...WORDS, ...ASIDE];
const filled = (t: Transaction, f: MergeField) => fieldKey(t, f) !== "";

/**
 * The picks the dialog starts from. Date, amount and status are the bank
 * row's: it says when and how much the bank moved. Payee, category, memo and
 * tags come from the more complete row, the one with more of the four filled
 * in; on a tie, from the other row, as what a person typed reads better than
 * the bank's text. Vehicle, info and payment mode follow them. With `keep`, the
 * side to keep on Review, every field is that row's. A word the chosen row
 * leaves empty comes from the row that has it. When only one of the two is
 * cleared and the amounts are the same, so is the merged one: the other can be
 * the bank's pending form of it, which no sync would clear any more. With
 * another amount it would call cleared a figure that the bank did not book.
 */
export function defaultPicks(rows: [Transaction, Transaction], keep?: Side): Picks {
  const count = (t: Transaction) => WORDS.filter((f) => filled(t, f)).length;
  const words: Side = keep ?? (count(rows[0]) > count(rows[1]) ? 0 : 1);
  const all: Side = keep ?? 0;
  const [a, b] = rows.map((r) => r.status);
  const sameAmount = rows[0].amount === rows[1].amount;
  const picks: Picks = {
    date: all,
    amount: all,
    status:
      sameAmount && a === CLEARED && b === 0 ? 0 : sameAmount && a === 0 && b === CLEARED ? 1 : all,
    payee: 0,
    category: 0,
    memo: 0,
    vehicle: 0,
    info: 0,
    paymentMode: 0,
    tags: 0,
  };
  for (const f of FILLED_IN) {
    const other: Side = words === 0 ? 1 : 0;
    picks[f] = filled(rows[words], f) || !filled(rows[other], f) ? words : other;
  }
  return picks;
}

/** The picks as they stand: the reader's over the first ones, the locked over both. */
export function currentPicks(
  rows: [Transaction, Transaction],
  chosen: Partial<Picks>,
  keep?: Side,
): Picks {
  const picks = { ...defaultPicks(rows, keep), ...chosen };
  const side = reconciledSide(rows);
  if (side !== null) for (const f of CHECKED) picks[f] = side;
  if (fuelTogether(rows)) picks.memo = picks.vehicle;
  return picks;
}

/** The fields the kept row takes from the other one: what the server is sent. */
export const takeFromOther = (rows: [Transaction, Transaction], picks: Picks): MergeField[] =>
  MERGE_FIELDS.filter((f) => picks[f] === 1 && !sameField(rows, f));

/** The fields the kept row keeps of its own, said only where the server asks for it. */
export const keepOwn = (rows: [Transaction, Transaction], picks: Picks): MergeField[] =>
  ASIDE.filter((f) => picks[f] === 0 && !sameField(rows, f));

/** The row the merge leaves, for the preview under the choices. */
export function mergedRow(rows: [MergeRow, MergeRow], picks: Picks): MergeRow {
  const from = (f: MergeField) => rows[picks[f]];
  return {
    ...rows[0],
    date: from("date").date,
    amount: from("amount").amount,
    status: from("status").status,
    payeeId: from("payee").payeeId,
    payeeName: from("payee").payeeName,
    categoryId: from("category").categoryId,
    categoryName: from("category").categoryName,
    memo: from("memo").memo,
    tags: from("tags").tags,
  };
}

/** Why two rows cannot be merged, or null when they can. */
export function mergeBlock(
  rows: Pick<Transaction, "accountId" | "transferId" | "isSplit">[],
): "accounts" | "transfer" | "split" | null {
  if (rows.some((r) => r.transferId != null)) return "transfer";
  if (rows.some((r) => r.isSplit)) return "split";
  if (new Set(rows.map((r) => r.accountId)).size > 1) return "accounts";
  return null;
}
