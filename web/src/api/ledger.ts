import { api, ApiError, reconciledLimit, type ReconciledCount } from "./core";
import type { CurrencyInfo } from "./structure";

// --- Transactions ---

export interface Split {
  categoryId?: number | null;
  amount: number;
  memo?: string;
}

export interface Transaction {
  id: number;
  accountId: number;
  date: string;
  amount: number;
  paymentMode: number;
  status: number;
  info: string;
  payeeId?: number | null;
  categoryId?: number | null;
  vehicleId?: number | null;
  memo: string;
  isSplit: boolean;
  tags: string[];
  splits?: Split[];
  payeeName?: string;
  categoryName?: string;
  transferId?: number | null;
  transferAccountId?: number | null;
  attachmentCount?: number;
  /** The bank's or a mail's ("mail:…") reference of an imported row; single transaction only. */
  importRef?: string;
  /** Written by an import or a restore, without a reference; single transaction only. */
  fromFile?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TransactionInput {
  accountId: number;
  date: string;
  amount: number;
  paymentMode?: number;
  status?: number;
  info?: string;
  payeeId?: number | null;
  categoryId?: number | null;
  vehicleId?: number | null;
  memo?: string;
  tags?: string[];
  splits?: Split[];
  /** On create only: the template the entry was filled in from (#560). */
  templateId?: number | null;
}

export interface TransactionPage {
  transactions: Transaction[];
  total: number;
}

export const listTransactions = (walletId: number, accountId: number, limit = 100, offset = 0) =>
  api.get<TransactionPage>(
    `/api/v1/wallets/${walletId}/transactions?accountId=${accountId}&limit=${limit}&offset=${offset}`,
  );

/** The wallet's latest transactions across all its accounts, newest first, up to `to` (the reader's today). */
export const listLatestTransactions = (walletId: number, limit: number, to: string) =>
  api.get<TransactionPage>(`/api/v1/wallets/${walletId}/transactions?limit=${limit}&to=${to}`);

export const createTransaction = (walletId: number, body: TransactionInput) =>
  api.post<Transaction>(`/api/v1/wallets/${walletId}/transactions`, body);

export const getTransaction = (walletId: number, id: number) =>
  api.get<Transaction>(`/api/v1/wallets/${walletId}/transactions/${id}`);

// `known`, here and below: how many reconciled transactions the reader knows the
// change touches (askReconciled.ts). Without it the server refuses nothing.
export const updateTransaction = (
  walletId: number,
  id: number,
  body: TransactionInput,
  known?: number,
) =>
  api.patch<Transaction>(
    `/api/v1/wallets/${walletId}/transactions/${id}`,
    body,
    reconciledLimit(known),
  );

export const deleteTransaction = (walletId: number, id: number, known?: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/transactions/${id}`, reconciledLimit(known));

/**
 * The reconciled transactions that deleting these, or editing these transfers,
 * would touch: the other side of a transfer counts too.
 */
export const countReconciled = (walletId: number, ids: number[]) =>
  api
    .post<ReconciledCount>(`/api/v1/wallets/${walletId}/transactions/reconciled`, { ids })
    .catch((err: unknown) => {
      // Without a code it is not CloudBank's own answer: the route is not there.
      const missing = err instanceof ApiError && !err.code && [404, 405].includes(err.status);
      throw missing ? new ApiError(err.status, err.message, "older_server") : err;
    });

// --- Attachments ---

export interface Attachment {
  id: number;
  transactionId: number;
  filename: string;
  contentType: string;
  size: number;
  createdAt: string;
}

export const listAttachments = (walletId: number, transactionId: number) =>
  api.get<Attachment[]>(`/api/v1/wallets/${walletId}/attachments?transactionId=${transactionId}`);

// uploadAttachment posts a multipart form. It does not use the JSON `request`
// helper because the browser must set the multipart Content-Type/boundary.
export const uploadAttachment = async (
  walletId: number,
  transactionId: number,
  file: File,
): Promise<Attachment> => {
  const form = new FormData();
  form.append("transactionId", String(transactionId));
  form.append("file", file);
  const res = await fetch(`/api/v1/wallets/${walletId}/attachments`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "X-Requested-With": "XMLHttpRequest" },
    body: form,
  });
  if (!res.ok) {
    let message = res.statusText;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body?.error?.message) message = body.error.message;
    } catch {
      // non-JSON error body; keep statusText
    }
    throw new ApiError(res.status, message);
  }
  return (await res.json()) as Attachment;
};

export const deleteAttachment = (walletId: number, id: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/attachments/${id}`);

// attachmentUrl is the direct download/preview link (cookie-authenticated).
export const attachmentUrl = (walletId: number, id: number) =>
  `/api/v1/wallets/${walletId}/attachments/${id}`;

export const findDuplicateTransactions = (
  walletId: number,
  accountId: number,
  date: string,
  amount: number,
) =>
  api.get<Transaction[]>(
    `/api/v1/wallets/${walletId}/transactions/duplicates?accountId=${accountId}&date=${date}&amount=${amount}`,
  );

export const listTags = (walletId: number) => api.get<string[]>(`/api/v1/wallets/${walletId}/tags`);

export interface TagInfo {
  id: number;
  name: string;
  count: number;
}

export const listTagsWithCounts = (walletId: number) =>
  api.get<TagInfo[]>(`/api/v1/wallets/${walletId}/tags/manage`);

/** Makes a tag no transaction carries yet (#556); a name in use is a 409. */
export const createTag = (walletId: number, name: string) =>
  api.post<TagInfo>(`/api/v1/wallets/${walletId}/tags`, { name });

/** What one tag held in a period (#556). */
export interface TagActivity {
  tagId: number;
  count: number;
  /** Their net sum, money in and out together, in the base currency's minor units. */
  amount: number;
  /** The latest transaction on or before the period's end, however long ago. */
  lastDate: string;
  /** At most two, the most frequent first; a split counts once per line. */
  categories: { categoryId: number; count: number }[];
}

export interface TagActivityResult {
  from: string;
  to: string;
  /** Every tag on a transaction up to `to`; one never used is absent. */
  tags: TagActivity[];
  currency: CurrencyInfo | null;
}

export const getTagActivity = (walletId: number, from: string, to: string) =>
  api.get<TagActivityResult>(`/api/v1/wallets/${walletId}/tags/activity?from=${from}&to=${to}`);

export const renameTag = (walletId: number, tagId: number, name: string) =>
  api.patch<void>(`/api/v1/wallets/${walletId}/tags/${tagId}`, { name });

export const mergeTag = (walletId: number, tagId: number, targetId: number) =>
  api.post<void>(`/api/v1/wallets/${walletId}/tags/${tagId}/merge`, { targetId });

export const deleteTag = (walletId: number, tagId: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/tags/${tagId}`);

// --- Register (account ledger with running balance) ---

export interface RegisterRow extends Transaction {
  runningBalance: number;
  /** Read from a bank mail, and not booked by the bank yet (#660). */
  fromMail: boolean;
}

export interface RegisterSummary {
  bank: number;
  today: number;
  future: number;
  /** Initial + every reconciled amount, whatever its date: reconcile's cleared balance (#846). */
  reconciled?: number;
}

export interface RegisterPage {
  rows: RegisterRow[];
  summary: RegisterSummary;
}

/** One window of the register, filtered and sorted by the server (#844). */
export interface RegisterWindow extends RegisterPage {
  /** How many rows the filters keep. */
  total: number;
  offset: number;
  /** Rows newer than the newest one kept that the filters hide. */
  hiddenNewer: number;
  /**
   * The lines for the reconciled rows the status filter hides (#848): the one
   * above each row of the window and, on the window holding the last row, the
   * one after it. `before` is a place in the whole ledger.
   */
  reconciledMarks: ReconciledMark[];
}

/** A line standing for a run of hidden reconciled rows (#480). */
export interface ReconciledMark {
  /** The row the line sits above, or the number of rows for one after the last. */
  before: number;
  count: number;
  /** The run's oldest and newest dates, civil `YYYY-MM-DD`. */
  from: string;
  to: string;
  /** Every older transaction of the account is reconciled, so the line closes the ledger. */
  closesLedger: boolean;
}

/**
 * `limit` rows of the register from `offset`, newest first unless `query`
 * (filters and sort, as registerPaging.ts writes them) says otherwise.
 */
export const getRegisterWindow = (
  walletId: number,
  accountId: number,
  offset: number,
  limit: number,
  query = "",
) => {
  const p = new URLSearchParams(query);
  p.set("accountId", String(accountId));
  p.set("limit", String(limit));
  p.set("offset", String(offset));
  return api.get<RegisterWindow>(`/api/v1/wallets/${walletId}/transactions/register?${p}`);
};

/**
 * Every row the register's filters keep, in its order, with what a selection
 * needs of each (#846): parallel columns, plus the transfer of each transfer
 * leg by row id and the split rows. `query` is as for getRegisterWindow.
 */
export interface RegisterSelection {
  ids: number[];
  amounts: number[];
  statuses: number[];
  transfers: Record<string, number>;
  splits: number[];
}

export const getRegisterSelection = (walletId: number, accountId: number, query = "") => {
  const p = new URLSearchParams(query);
  p.set("accountId", String(accountId));
  return api.get<RegisterSelection>(
    `/api/v1/wallets/${walletId}/transactions/register/selection?${p}`,
  );
};

/**
 * Where one row sits in the register under `query` (#847): its 0-based index
 * among the rows the filters keep, in the register's order, or null when the
 * filters hide it. `query` is as for getRegisterWindow.
 */
export const getRegisterPosition = (
  walletId: number,
  accountId: number,
  transactionId: number,
  query = "",
) => {
  const p = new URLSearchParams(query);
  p.set("accountId", String(accountId));
  p.set("transactionId", String(transactionId));
  return api.get<{ index: number | null }>(
    `/api/v1/wallets/${walletId}/transactions/register/position?${p}`,
  );
};

// --- Wallet-wide register search ---

export interface SearchRow extends Transaction {
  accountName: string;
}

export interface TransactionSearch {
  rows: SearchRow[];
  total: number;
  limit: number;
  offset: number;
}

export interface SearchOptions {
  account?: number; // limit to one account
  from?: string;
  to?: string;
  status?: number;
  amountMin?: number;
  amountMax?: number;
  limit?: number;
  offset?: number;
}

export const searchTransactions = (walletId: number, q: string, opts: SearchOptions = {}) => {
  const p = new URLSearchParams({ q });
  if (opts.account) p.set("account", String(opts.account));
  if (opts.from) p.set("from", opts.from);
  if (opts.to) p.set("to", opts.to);
  if (opts.status != null) p.set("status", String(opts.status));
  if (opts.amountMin != null) p.set("amountMin", String(opts.amountMin));
  if (opts.amountMax != null) p.set("amountMax", String(opts.amountMax));
  if (opts.limit != null) p.set("limit", String(opts.limit));
  if (opts.offset != null) p.set("offset", String(opts.offset));
  return api.get<TransactionSearch>(
    `/api/v1/wallets/${walletId}/transactions/search?${p.toString()}`,
  );
};

export const setTransactionStatus = (
  walletId: number,
  id: number,
  status: number,
  known?: number,
) =>
  api.patch<void>(
    `/api/v1/wallets/${walletId}/transactions/${id}/status`,
    { status },
    reconciledLimit(known),
  );

/**
 * Puts a transaction on another account; of a transfer, only this side. A
 * reconciled one arrives as cleared, and `replacementId` is reconciled in its place.
 */
export const moveTransaction = (
  walletId: number,
  id: number,
  accountId: number,
  known?: number,
  replacementId?: number,
) =>
  api.patch<void>(
    `/api/v1/wallets/${walletId}/transactions/${id}/account`,
    { accountId, replacementId },
    reconciledLimit(known),
  );

export type BulkField = "status" | "category" | "payee" | "paymentMode";

export const bulkEditTransactions = (
  walletId: number,
  ids: number[],
  field: BulkField,
  value: number | null,
  known?: number,
) =>
  api.post<{ updated: number }>(
    `/api/v1/wallets/${walletId}/transactions/bulk`,
    { ids, field, value },
    reconciledLimit(known),
  );

export const bulkDeleteTransactions = (walletId: number, ids: number[], known?: number) =>
  api.post<{ deleted: number }>(
    `/api/v1/wallets/${walletId}/transactions/bulk-delete`,
    { ids },
    reconciledLimit(known),
  );

export const bulkTagTransactions = (
  walletId: number,
  ids: number[],
  tags: string[],
  replace: boolean,
  known?: number,
) =>
  api.post<{ updated: number }>(
    `/api/v1/wallets/${walletId}/transactions/bulk-tags`,
    { ids, tags, replace },
    reconciledLimit(known),
  );

/** Each row its own category, and payee where given; all or nothing (#706). */
export const bulkCategorizeTransactions = (
  walletId: number,
  rows: { id: number; payeeId?: number; categoryId: number }[],
) =>
  api.post<{ updated: number }>(`/api/v1/wallets/${walletId}/transactions/bulk-categorize`, {
    rows,
  });

// --- Bank-sync review (uncategorized imports + duplicate finder) ---

export interface ReviewTxn {
  id: number;
  accountId: number;
  date: string;
  amount: number;
  memo: string;
  info: string;
  paymentMode: number;
  payeeId?: number | null;
  categoryId?: number | null;
  isSplit: boolean;
  status: number;
  importRef?: string;
  /** Duplicate pairs only. */
  tags?: string[];
  /** Duplicate pairs only: the transfer, and the other leg's account. */
  transferId?: number | null;
  transferAccountId?: number | null;
  /** Duplicate pairs only: the other leg, when it is reconciled. */
  transferReconciledId?: number | null;
}
export interface DuplicatePair {
  a: ReviewTxn;
  b: ReviewTxn;
}
/** Two transactions that look alike for a known reason (#995, #996). */
export interface FinePair extends DuplicatePair {
  reason: "reconciled" | "schedule";
}
/** A row from a bank mail the bank has not booked after 5 days (#660). */
export interface UnconfirmedRow extends ReviewTxn {
  /** Up to 3 bank rows of its account within 7 days, nearest amount first, then date. */
  bankRows: ReviewTxn[];
}
/** A refused card's payment and its reversal, both from mails, never booked. */
export interface ReversalPair {
  payment: ReviewTxn;
  reversal: ReviewTxn;
}
/** An unconfirmed row, or a reversal pair (its payment, with the reversal), put off until a day. */
export interface SnoozedRow extends ReviewTxn {
  until: string;
  reversal?: ReviewTxn;
}
export interface ReviewResult {
  needsCategory: ReviewTxn[];
  duplicates: DuplicatePair[];
  /** Kept out of duplicates and of the counts. */
  probablyFine: FinePair[];
  unconfirmed: UnconfirmedRow[];
  reversals: ReversalPair[];
  snoozed: SnoozedRow[];
}

export const getTransactionReview = (walletId: number) =>
  api.get<ReviewResult>(`/api/v1/wallets/${walletId}/transactions/review`);

/** How many rows the review's two main lists hold, without the rows (#832). */
export interface ReviewCounts {
  needsCategory: number;
  duplicates: number;
}

export const getTransactionReviewCounts = (walletId: number) =>
  api.get<ReviewCounts>(`/api/v1/wallets/${walletId}/transactions/review/counts`);

export const dismissDuplicatePair = (walletId: number, aId: number, bId: number) =>
  api.post<void>(`/api/v1/wallets/${walletId}/transactions/duplicates/dismiss`, { aId, bId });

/** Every possible duplicate, or every probably fine pair. */
export const dismissAllDuplicatePairs = (walletId: number, probablyFine = false) =>
  api.post<{ dismissed: number }>(
    `/api/v1/wallets/${walletId}/transactions/duplicates/${probablyFine ? "dismiss-probably-fine" : "dismiss-all"}`,
    {},
  );

/**
 * Review's Keep this for a transfer or a split, which mergeRows does not take: the
 * dropped row is deleted, with its transfer's other leg. Refused when either is
 * reconciled.
 */
export const mergeTransactions = (walletId: number, keepId: number, dropId: number) =>
  api.post<void>(`/api/v1/wallets/${walletId}/transactions/merge`, { keepId, dropId });

/**
 * The merge of the register (#786) and of Review: the kept row takes the `take`
 * fields from the dropped one, and keeps the `keep` ones though the two differ. The
 * token undoes it while it is the wallet's last. An empty `keep` is left out: a phone
 * sends its merges on to its server, and one before `keep` refuses a body with it.
 */
export const mergeRows = (
  walletId: number,
  keepId: number,
  dropId: number,
  take: string[],
  keep: string[],
  known?: number,
) =>
  api.post<{ token: string }>(
    `/api/v1/wallets/${walletId}/transactions/merge`,
    { keepId, dropId, take, ...(keep.length > 0 && { keep }) },
    reconciledLimit(known),
  );

export const undoTransactionMerge = (walletId: number, token: string) =>
  api.del<void>(
    `/api/v1/wallets/${walletId}/transactions/merge?token=${encodeURIComponent(token)}`,
  );

export const mergeMailTransaction = (walletId: number, mailId: number, bankId: number) =>
  api.post<void>(`/api/v1/wallets/${walletId}/transactions/merge-mail`, { mailId, bankId });

/** Snoozes the review rows, a pair's two together, until a civil date, for the wallet. */
export const snoozeReviewRows = (walletId: number, ids: number[], until: string) =>
  Promise.all(
    ids.map((id) =>
      api.put<void>(`/api/v1/wallets/${walletId}/transactions/${id}/snooze`, { until }),
    ),
  );

/** Brings snoozed review rows back now. */
export const unsnoozeReviewRows = (walletId: number, ids: number[]) =>
  Promise.all(
    ids.map((id) => api.del<void>(`/api/v1/wallets/${walletId}/transactions/${id}/snooze`)),
  );
