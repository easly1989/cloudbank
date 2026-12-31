// Review's "Keep this" (#999): the merge window for two ordinary rows, a question
// for a transfer or a split, and nothing at all when a reconciled row would go.
import { MantineProvider } from "@mantine/core";
import { Notifications, notifications } from "@mantine/notifications";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import {
  ApiError,
  countReconciled,
  deleteTransaction,
  deleteTransfer,
  dismissDuplicatePair,
  getTransaction,
  getTransactionReview,
  mergeRows,
  mergeTransactions,
  undoTransactionMerge,
  type ReviewTxn,
} from "../api/client";
import { type Ask, ConfirmContext } from "../components/confirmContext";
import type { SendEdit } from "../components/TransactionForm";
import { i18nReady } from "../i18n";
import { ReviewPage } from "./ReviewPage";

vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  getTransactionReview: vi.fn(),
  getTransaction: vi.fn(),
  mergeRows: vi.fn(),
  mergeTransactions: vi.fn(() => Promise.resolve()),
  undoTransactionMerge: vi.fn(() => Promise.resolve()),
  dismissDuplicatePair: vi.fn(() => Promise.resolve()),
  countReconciled: vi.fn(),
  deleteTransaction: vi.fn(() => Promise.resolve()),
  deleteTransfer: vi.fn(() => Promise.resolve()),
  listAccounts: vi.fn(() =>
    Promise.resolve(
      ["Everyday", "Savings"].map((name, i) => ({
        id: i + 1,
        name,
        currencyFracDigits: 2,
        currencyDecimalChar: ".",
        currencyGroupChar: ",",
        currencySymbol: "$",
        currencySymbolPrefix: true,
      })) as never,
    ),
  ),
  listCategories: vi.fn(() => Promise.resolve([])),
  listPayees: vi.fn(() => Promise.resolve([])),
  listTemplates: vi.fn(() => Promise.resolve([])),
}));
vi.mock(import("../api/ai"), async (original) => ({
  ...(await original()),
  getAISettings: vi.fn(() => Promise.resolve({ enabled: false } as never)),
}));
vi.mock("../wallet/WalletProvider", () => ({ useWallet: () => ({ currentWallet: { id: 1 } }) }));
vi.mock("../dates", async (original) => ({
  ...(await original<typeof import("../dates")>()),
  useDateFormat: () => (d: string) => d.slice(0, 10),
}));
vi.mock("../components/PageHeader", () => ({ PageHeader: () => null }));
// The entry sheet, as far as the page is concerned: what it opens on.
interface Sheet {
  editing: { id: number } | null;
  editingTransferId: number | null;
  sendEdit: SendEdit;
  onClose: () => void;
}
const sheet = vi.fn<(props: Sheet) => null>(() => null);
vi.mock("../components/TransactionForm", () => ({ TransactionForm: (p: Sheet) => sheet(p) }));

beforeAll(async () => {
  await i18nReady;
});
const confirm = vi.fn<Ask>();
beforeEach(() => {
  vi.clearAllMocks();
  notifications.clean();
  confirm.mockReset().mockResolvedValue(true);
  let merges = 0;
  vi.mocked(mergeRows)
    .mockReset()
    .mockImplementation(() => Promise.resolve({ token: `t${++merges}` }));
  vi.mocked(countReconciled).mockResolvedValue({ count: 0, accounts: [] });
});

const txn = (id: number, over: Partial<ReviewTxn> = {}): ReviewTxn => ({
  id,
  accountId: 1,
  date: `2026-03-0${id}`,
  amount: -1000,
  memo: `memo ${id}`,
  info: "",
  paymentMode: 0,
  isSplit: false,
  status: 0,
  ...over,
});
const transfer = (id: number, over: Partial<ReviewTxn> = {}) =>
  txn(id, { transferId: id * 10, transferAccountId: 2, ...over });

/** Opens the page on one pair, in the list or among the probably fine. */
async function open(a: ReviewTxn, b: ReviewTxn, fine = false) {
  vi.mocked(getTransactionReview).mockResolvedValue({
    needsCategory: [],
    duplicates: fine ? [] : [{ a, b }],
    probablyFine: fine ? [{ a, b, reason: "reconciled" }] : [],
    unconfirmed: [],
    reversals: [],
    snoozed: [],
  });
  vi.mocked(getTransaction).mockImplementation((_w, id) =>
    Promise.resolve({
      ...(id === a.id ? a : b),
      tags: [],
      createdAt: "2026-03-10T08:00:00Z",
    } as never),
  );
  render(
    <MantineProvider>
      <Notifications />
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ConfirmContext.Provider value={confirm}>
          <MemoryRouter initialEntries={["/review"]}>
            <ReviewPage />
          </MemoryRouter>
        </ConfirmContext.Provider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  if (fine) fireEvent.click(await screen.findByRole("button", { name: "Probably fine (1)" }));
  await screen.findAllByText("Everyday");
}
const keep = (i: number) => screen.getAllByRole("button", { name: "Keep this" })[i];
const press = (name: string, i: number) =>
  fireEvent.click(screen.getAllByRole("button", { name })[i]);
const merge = async () =>
  within(await screen.findByRole("dialog")).findByRole("button", { name: "Merge" });
/** The words of the last question. */
const asked = () => {
  const { title, body } = confirm.mock.lastCall![0];
  const words = (n: ReactNode) =>
    new DOMParser().parseFromString(renderToStaticMarkup(<>{n}</>), "text/html").body.textContent;
  return [words(title), words(body)];
};

it.each([
  ["the list", false],
  ["probably fine", true],
])("opens the merge window on the side to keep, and writes nothing yet: %s", async (_, fine) => {
  await open(txn(1, { importRef: "eb:1" }), txn(2), fine);
  keep(1).focus();
  fireEvent.click(keep(1));
  const button = await merge();
  expect(screen.getByRole("radio", { name: "2 · Date: 2026-03-02" })).toBeChecked();
  expect(screen.getByRole("radio", { name: "2 · Memo: memo 2" })).toBeChecked();
  expect(mergeRows).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  // The bank's row is the one that stays, with the other's fields.
  fireEvent.click(button);
  await waitFor(() => expect(mergeRows).toHaveBeenCalledTimes(1));
  expect(vi.mocked(mergeRows).mock.lastCall).toEqual([1, 1, 2, ["date", "memo"], [], 0]);
  expect(mergeTransactions).not.toHaveBeenCalled();
});

it("gives the focus back to the button when the window is closed", async () => {
  await open(txn(1), txn(2));
  keep(1).focus();
  fireEvent.click(keep(1));
  await merge();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(keep(1)).toHaveFocus());
  expect(mergeRows).not.toHaveBeenCalled();
});

it("treats a row from a bank mail as the bank's", async () => {
  await open(txn(1), txn(2, { importRef: "mail:x" }));
  fireEvent.click(keep(0));
  fireEvent.click(await merge());
  await waitFor(() => expect(mergeRows).toHaveBeenCalledTimes(1));
  expect(vi.mocked(mergeRows).mock.lastCall?.slice(1, 4)).toEqual([2, 1, ["date", "memo"]]);
});

it("offers Undo merge after it, one message at a time", async () => {
  await open(txn(1), txn(2));
  for (const n of [1, 2]) {
    fireEvent.click(keep(0));
    fireEvent.click(await merge());
    await waitFor(() => expect(mergeRows).toHaveBeenCalledTimes(n));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }
  await waitFor(() => expect(screen.getAllByText(/^Rows merged: /)).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: "Undo merge" }));
  await waitFor(() => expect(undoTransactionMerge).toHaveBeenCalledWith(1, "t2"));
  expect(await screen.findByText("Merge undone")).toBeTruthy();
});

it.each([
  [
    transfer(2),
    "This deletes the transfer of 2026-03-02 for $10.00. It also deletes the other side, in Savings.",
  ],
  [txn(2, { isSplit: true }), "This deletes the split transaction of 2026-03-02 for $10.00."],
  [txn(2), "This deletes the transaction of 2026-03-02 for $10.00."],
])("asks before a pair that cannot be merged loses a row", async (other, body) => {
  await open(transfer(1), other);
  confirm.mockResolvedValueOnce(false);
  fireEvent.click(keep(0));
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(asked()).toEqual([
    "Keep this one and delete the other?",
    `${body}\n\nIt cannot be undone.`,
  ]);
  expect(confirm.mock.lastCall?.[0].danger).toBe(true);
  expect(mergeTransactions).not.toHaveBeenCalled();
  fireEvent.click(keep(0));
  await waitFor(() => expect(mergeTransactions).toHaveBeenCalledWith(1, 1, 2));
  expect(mergeRows).not.toHaveBeenCalled();
});

it.each([
  ["the other one", { status: 2 }, /^This would delete the other one/, "account=1&txn=2"],
  [
    "the other side of its transfer",
    { transferReconciledId: 9 },
    /^This would also delete the other side of the transfer, in Savings/,
    "account=2&txn=9",
  ],
])("is off when %s is reconciled, and says why", async (_, over, why, link) => {
  await open(transfer(1), transfer(2, over));
  expect(keep(0)).toHaveAttribute("aria-disabled", "true");
  const notice = screen.getByRole("note");
  expect(notice.textContent).toMatch(why);
  expect(keep(0)).toHaveAttribute("aria-describedby", notice.id);
  expect(within(notice).getByRole("link")).toHaveAttribute("href", `/transactions?${link}`);
  fireEvent.click(keep(0));
  expect(confirm).not.toHaveBeenCalled();
  // Keeping the reconciled one is fine.
  expect(keep(1)).not.toHaveAttribute("aria-disabled");
  fireEvent.click(keep(1));
  await waitFor(() => expect(mergeTransactions).toHaveBeenCalledWith(1, 2, 1));
});

it("says so when the server refuses, and reads the pairs again", async () => {
  await open(transfer(1), transfer(2));
  vi.mocked(mergeTransactions).mockRejectedValueOnce(
    new ApiError(409, "no", "reconciled_transaction"),
  );
  fireEvent.click(keep(0));
  expect(await screen.findByText(/would delete a reconciled transaction/)).toBeTruthy();
  await waitFor(() => expect(getTransactionReview).toHaveBeenCalledTimes(2));
});

it("asks before the bin takes a reconciled row, as the register does", async () => {
  await open(txn(1, { status: 2 }), transfer(2));
  vi.mocked(countReconciled).mockResolvedValue({
    count: 1,
    accounts: [{ id: 1, name: "Everyday", count: 1 }],
  });
  press("Delete", 0);
  await waitFor(() => expect(deleteTransaction).toHaveBeenCalledWith(1, 1, 1));
  expect(asked()[0]).toBe("Delete a reconciled transaction?");
  // A transfer: both sides, the reconciled one in the other account named.
  vi.mocked(countReconciled).mockResolvedValue({
    count: 1,
    accounts: [{ id: 2, name: "Savings", count: 1 }],
  });
  press("Delete", 1);
  await waitFor(() => expect(deleteTransfer).toHaveBeenCalledWith(1, 20, 1));
  expect(asked()[1]).toMatch(/The one in Savings is reconciled/);
});

it("asks before the pencil opens a reconciled row, and opens a transfer as one", async () => {
  await open(txn(1, { status: 2 }), transfer(2));
  confirm.mockResolvedValueOnce(false);
  press("Edit", 0);
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(asked()).toEqual([
    "Edit a reconciled transaction?",
    "This transaction is reconciled. Edit it anyway?",
  ]);
  expect(sheet).not.toHaveBeenCalled();
  press("Edit", 0);
  await waitFor(() => expect(sheet.mock.lastCall?.[0].editing).toMatchObject({ id: 1 }));
  // The edit says how many reconciled rows the reader knows of.
  const edit = vi.fn(() => Promise.resolve("saved"));
  await sheet.mock.lastCall?.[0].sendEdit(edit, false);
  expect(edit).toHaveBeenCalledWith(1);
  // The pair waits while its form is open (#1044).
  act(() => sheet.mock.lastCall?.[0].onClose());
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Edit" })[1]).toBeEnabled());
  press("Edit", 1);
  await waitFor(() =>
    expect(sheet.mock.lastCall?.[0]).toMatchObject({ editing: null, editingTransferId: 20 }),
  );
  expect(confirm).toHaveBeenCalledTimes(2);
});

it("marks a pair as not duplicates with one click", async () => {
  await open(txn(1, { status: 2 }), txn(2, { status: 2 }));
  press("Not a duplicate", 0);
  await waitFor(() => expect(dismissDuplicatePair).toHaveBeenCalledWith(1, 1, 2));
  expect(confirm).not.toHaveBeenCalled();
});
