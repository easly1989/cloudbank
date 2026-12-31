// A pair of Review waits from a choice on it until it has left, or the choice has
// failed (#1044): only that pair, and those a row of which may be about to go.
import { MantineProvider } from "@mantine/core";
import { Notifications, notifications } from "@mantine/notifications";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { getAISettings, getAIUnusual } from "../api/ai";
import {
  countReconciled,
  deleteTransaction,
  deleteTransfer,
  dismissAllDuplicatePairs,
  dismissDuplicatePair,
  getTransaction,
  getTransactionReview,
  mergeRows,
  mergeTransactions,
  undoTransactionMerge,
  type FinePair,
  type ReviewTxn,
} from "../api/client";
import { type Ask, ConfirmContext } from "../components/confirmContext";
import { i18nReady } from "../i18n";
import { ReviewPage } from "./ReviewPage";

vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  getTransactionReview: vi.fn(),
  getTransaction: vi.fn(),
  mergeRows: vi.fn(),
  mergeTransactions: vi.fn(),
  undoTransactionMerge: vi.fn(() => Promise.resolve()),
  dismissDuplicatePair: vi.fn(),
  dismissAllDuplicatePairs: vi.fn(),
  countReconciled: vi.fn(() => Promise.resolve({ count: 0, accounts: [] })),
  deleteTransaction: vi.fn(),
  deleteTransfer: vi.fn(),
  listAccounts: vi.fn(() => Promise.resolve([{ id: 1, name: "Everyday" }] as never)),
  listCategories: vi.fn(() => Promise.resolve([])),
  listPayees: vi.fn(() => Promise.resolve([])),
  listTemplates: vi.fn(() => Promise.resolve([])),
}));
vi.mock(import("../api/ai"), async (original) => ({
  ...(await original()),
  getAISettings: vi.fn(),
  getAIUnusual: vi.fn(),
}));
vi.mock("../wallet/WalletProvider", () => ({ useWallet: () => ({ currentWallet: { id: 1 } }) }));
vi.mock("../dates", async (original) => ({
  ...(await original<typeof import("../dates")>()),
  useDateFormat: () => (d: string) => d.slice(0, 10),
}));
vi.mock("../components/PageHeader", () => ({ PageHeader: () => null }));
interface Sheet {
  onClose: () => void;
  onSaved: () => void;
  sendEdit: <T>(edit: () => Promise<T>) => Promise<T | null>;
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
  vi.mocked(getAISettings).mockResolvedValue({ enabled: false } as never);
});
afterEach(() => onlineManager.setOnline(true));

const txn = (id: number, over: Partial<ReviewTxn> = {}): ReviewTxn => ({
  id,
  accountId: 1,
  date: `2026-03-${String(id).padStart(2, "0")}`,
  amount: -1000,
  memo: `memo ${id}`,
  info: "",
  paymentMode: 0,
  isSplit: false,
  status: 0,
  ...over,
});
type Two = [ReviewTxn, ReviewTxn];

/** An answer the test gives when it wants to. */
function later<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const answer = (pairs: Two[], fine: Two[] = []) => ({
  needsCategory: [],
  duplicates: pairs.map(([a, b]) => ({ a, b })),
  probablyFine: fine.map(([a, b]): FinePair => ({ a, b, reason: "reconciled" })),
  unconfirmed: [],
  reversals: [],
  snoozed: [],
});

/** Goes to another page, and comes back to Review. */
let goTo: (page: "review" | "other") => void;

async function open(pairs: Two[], fine: Two[] = []) {
  vi.mocked(getTransactionReview).mockResolvedValue(answer(pairs, fine));
  vi.mocked(getTransaction).mockImplementation((_w, id) =>
    Promise.resolve({
      ...[...pairs, ...fine].flat().find((r) => r.id === id),
      tags: [],
      createdAt: "2026-03-10T08:00:00Z",
    } as never),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const app = (page: "review" | "other") => (
    <MantineProvider>
      <Notifications />
      <QueryClientProvider client={client}>
        <ConfirmContext.Provider value={confirm}>
          <MemoryRouter initialEntries={["/review"]}>
            {page === "review" && <ReviewPage />}
          </MemoryRouter>
        </ConfirmContext.Provider>
      </QueryClientProvider>
    </MantineProvider>
  );
  const { rerender } = render(app("review"));
  goTo = (page) => rerender(app(page));
  if (fine.length)
    fireEvent.click(await screen.findByRole("button", { name: `Probably fine (${fine.length})` }));
  await screen.findAllByText("Everyday");
  return client;
}
const card = (a: number, b: number) => document.getElementById(`pair-${a}-${b}`)!;
const button = (a: number, b: number, name: string, i = 0) =>
  within(card(a, b)).getAllByRole("button", { name })[i];
const press = (a: number, b: number, name: string, i = 0) => {
  button(a, b, name, i).focus();
  fireEvent.click(button(a, b, name, i));
};
const buttons = (a: number, b: number) =>
  within(card(a, b)).getAllByRole<HTMLButtonElement>("button");
const locked = (a: number, b: number) => {
  const off = buttons(a, b).map((x) => x.disabled);
  expect(new Set(off).size).toBe(1);
  return off[0];
};
const spinning = () => [...document.querySelectorAll("button[data-loading]")];
/** The next reload does not come back until the test says so. */
const holdReload = () => {
  const reload = later<ReturnType<typeof answer>>();
  vi.mocked(getTransactionReview).mockImplementation(() => reload.promise);
  return reload;
};

it.each([
  ["the list", false],
  ["probably fine", true],
])("locks only the pair chosen, then takes it out before the reload: %s", async (_, inFine) => {
  const pairs: Two[] = [
    [txn(1), txn(2)],
    [txn(3), txn(4)],
  ];
  await (inFine ? open([], pairs) : open(pairs));
  const saving = later<void>();
  vi.mocked(dismissDuplicatePair).mockReturnValue(saving.promise);
  holdReload();
  press(1, 2, "Not a duplicate");
  await waitFor(() => expect(locked(1, 2)).toBe(true));
  expect(buttons(1, 2)).toHaveLength(7);
  expect(spinning()).toEqual([button(1, 2, "Not a duplicate")]);
  expect(card(1, 2)).toHaveAttribute("aria-busy", "true");
  expect(within(card(1, 2)).getByText("Please wait…")).toBeTruthy();
  expect(screen.getAllByRole("status").some((s) => s.textContent === "Please wait…")).toBe(true);
  expect(locked(3, 4)).toBe(false);
  // The server has not answered: it stays, and says nothing yet.
  expect(screen.queryByText("Marked as not a duplicate")).toBeNull();
  await act(async () => saving.resolve());
  expect(await screen.findByText("Marked as not a duplicate")).toBeTruthy();
  await waitFor(() => expect(card(1, 2)).toBeNull());
  expect(locked(3, 4)).toBe(false);
});

it("keeps a lock for each pair when two are on their way", async () => {
  await open([
    [txn(1), txn(2)],
    [txn(3), txn(4)],
    [txn(5), txn(6)],
  ]);
  const first = later<void>();
  const second = later<void>();
  vi.mocked(dismissDuplicatePair)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  holdReload();
  press(1, 2, "Not a duplicate");
  press(3, 4, "Not a duplicate");
  await waitFor(() => expect(locked(3, 4)).toBe(true));
  expect(locked(1, 2)).toBe(true);
  await act(async () => second.resolve());
  await waitFor(() => expect(card(3, 4)).toBeNull());
  expect(locked(1, 2)).toBe(true);
  await act(async () => first.reject(new Error("no")));
  await waitFor(() => expect(locked(1, 2)).toBe(false));
  expect(card(3, 4)).toBeNull();
});

it("sends a choice once when it is clicked twice", async () => {
  await open([[txn(1), txn(2)]]);
  vi.mocked(dismissDuplicatePair).mockReturnValue(later<void>().promise);
  act(() => {
    button(1, 2, "Not a duplicate").click();
    button(1, 2, "Not a duplicate").click();
  });
  await waitFor(() => expect(locked(1, 2)).toBe(true));
  expect(dismissDuplicatePair).toHaveBeenCalledTimes(1);
});

it("does not bring the pair back from a reload asked for before the choice", async () => {
  const client = await open([
    [txn(1), txn(2)],
    [txn(3), txn(4)],
  ]);
  const old = holdReload();
  act(() => void client.invalidateQueries({ queryKey: ["review", 1] }));
  await waitFor(() => expect(getTransactionReview).toHaveBeenCalledTimes(2));
  vi.mocked(dismissDuplicatePair).mockResolvedValue(undefined);
  const fresh = holdReload();
  press(1, 2, "Not a duplicate");
  await waitFor(() => expect(card(1, 2)).toBeNull());
  await act(async () => old.resolve(answer([[txn(1), txn(2)]])));
  expect(card(1, 2)).toBeNull();
  await act(async () => fresh.resolve(answer([[txn(3), txn(4)]])));
  expect(card(1, 2)).toBeNull();
  expect(card(3, 4)).not.toBeNull();
});

it("works again after a failure, reads the pairs again and gives the focus back", async () => {
  await open([[txn(1), txn(2)]]);
  vi.mocked(dismissDuplicatePair).mockRejectedValueOnce(new Error("no"));
  press(1, 2, "Not a duplicate");
  await waitFor(() => expect(getTransactionReview).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(locked(1, 2)).toBe(false));
  await waitFor(() => expect(button(1, 2, "Not a duplicate")).toHaveFocus());
  expect(screen.queryByText("Marked as not a duplicate")).toBeNull();
  vi.mocked(dismissDuplicatePair).mockResolvedValueOnce(undefined);
  press(1, 2, "Not a duplicate");
  expect(await screen.findByText("Marked as not a duplicate")).toBeTruthy();
});

it("sends every choice at once when the browser says it is offline", async () => {
  await open([
    [txn(1), txn(2)],
    [txn(3, { isSplit: true }), txn(4)],
    [txn(5), txn(6)],
    [txn(7), txn(8)],
  ]);
  act(() => onlineManager.setOnline(false));
  for (const send of [dismissDuplicatePair, mergeTransactions, deleteTransaction, mergeRows])
    vi.mocked(send).mockRejectedValue(new TypeError("Failed to fetch"));
  press(1, 2, "Not a duplicate");
  await waitFor(() => expect(dismissDuplicatePair).toHaveBeenCalled());
  await waitFor(() => expect(locked(1, 2)).toBe(false));
  press(3, 4, "Keep this");
  await waitFor(() => expect(mergeTransactions).toHaveBeenCalled());
  await waitFor(() => expect(locked(3, 4)).toBe(false));
  press(5, 6, "Delete");
  await waitFor(() => expect(deleteTransaction).toHaveBeenCalled());
  await waitFor(() => expect(locked(5, 6)).toBe(false));
});

it("Keep this holds every pair with one of the two rows, and takes those of the other", async () => {
  const split = txn(2, { isSplit: true });
  await open([
    [txn(1), split],
    [split, txn(3)],
    [txn(1), txn(4)],
    [txn(5), txn(6)],
  ]);
  const saving = later<never>();
  vi.mocked(mergeTransactions).mockReturnValue(saving.promise);
  const reload = holdReload();
  press(1, 2, "Keep this");
  await waitFor(() => expect(locked(1, 2)).toBe(true));
  expect([locked(2, 3), locked(1, 4), locked(5, 6)]).toEqual([true, true, false]);
  expect(spinning()).toEqual([button(1, 2, "Keep this")]);
  await act(async () => saving.resolve(undefined as never));
  await waitFor(() => expect(card(1, 2)).toBeNull());
  expect(card(2, 3)).toBeNull();
  // The row that stayed may have changed: its pair waits for the reload.
  expect(locked(1, 4)).toBe(true);
  await act(async () => reload.resolve(answer([[txn(1), txn(4)]])));
  await waitFor(() => expect(locked(1, 4)).toBe(false));
});

it("Merge takes the pair out at once, and Undo merge brings it back", async () => {
  await open([
    [txn(1), txn(2)],
    [txn(2), txn(3)],
    [txn(5), txn(6)],
  ]);
  vi.mocked(mergeRows).mockResolvedValue({ token: "t1" });
  const reload = holdReload();
  press(1, 2, "Keep this");
  fireEvent.click(
    await within(await screen.findByRole("dialog")).findByRole("button", { name: "Merge" }),
  );
  await waitFor(() => expect(card(1, 2)).toBeNull());
  expect(card(2, 3)).toBeNull();
  await waitFor(() => expect(card(5, 6)).toHaveFocus());
  await act(async () => reload.resolve(answer([[txn(5), txn(6)]])));
  vi.mocked(getTransactionReview).mockResolvedValue(answer([[txn(1), txn(2)]]));
  fireEvent.click(await screen.findByRole("button", { name: "Undo merge" }));
  await waitFor(() => expect(undoTransactionMerge).toHaveBeenCalledWith(1, "t1"));
  await waitFor(() => expect(card(1, 2)).not.toBeNull());
  expect(locked(1, 2)).toBe(false);
});

it("Delete locks before it asks, with the other pairs of its row", async () => {
  await open([
    [txn(1), txn(2)],
    [txn(2), txn(3)],
    [txn(5), txn(6)],
  ]);
  const asked = later<boolean>();
  confirm.mockReturnValueOnce(asked.promise);
  press(1, 2, "Delete", 1);
  await waitFor(() => expect(confirm).toHaveBeenCalled());
  expect([locked(1, 2), locked(2, 3), locked(5, 6)]).toEqual([true, true, false]);
  await act(async () => asked.resolve(false));
  expect([locked(1, 2), locked(2, 3)]).toEqual([false, false]);
  await waitFor(() => expect(button(1, 2, "Delete", 1)).toHaveFocus());
  expect(deleteTransaction).not.toHaveBeenCalled();
  expect(getTransactionReview).toHaveBeenCalledTimes(1);

  const saving = later<never>();
  vi.mocked(deleteTransaction).mockReturnValue(saving.promise);
  holdReload();
  press(1, 2, "Delete", 1);
  await waitFor(() => expect(locked(1, 2)).toBe(true));
  expect(spinning()).toEqual([button(1, 2, "Delete", 1)]);
  expect([locked(2, 3), locked(5, 6)]).toEqual([true, false]);
  await act(async () => saving.resolve(undefined as never));
  expect(await screen.findByText("Deleted")).toBeTruthy();
  await waitFor(() => expect(card(1, 2)).toBeNull());
  expect(card(2, 3)).toBeNull();
  expect(card(5, 6)).not.toBeNull();
});

it("deletes one row of a pair when both are pressed before the question", async () => {
  await open([[txn(1), txn(2)]]);
  const count = later<{ count: number; accounts: never[] }>();
  vi.mocked(countReconciled).mockReturnValueOnce(count.promise).mockReturnValueOnce(count.promise);
  vi.mocked(deleteTransaction).mockReturnValue(later<never>().promise);
  act(() => {
    button(1, 2, "Delete", 0).click();
    button(1, 2, "Delete", 1).click();
  });
  await act(async () => count.resolve({ count: 0, accounts: [] }));
  await waitFor(() => expect(deleteTransaction).toHaveBeenCalled());
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(vi.mocked(deleteTransaction).mock.calls.map((c) => c[1])).toEqual([1]);
});

it("Delete unlocks when it fails", async () => {
  await open([[txn(1), txn(2)]]);
  vi.mocked(deleteTransaction).mockRejectedValueOnce(new Error("no"));
  press(1, 2, "Delete");
  await waitFor(() => expect(getTransactionReview).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(locked(1, 2)).toBe(false));
  expect(screen.queryByText("Deleted")).toBeNull();
  expect(countReconciled).toHaveBeenCalled();
});

it("a transfer that is deleted takes the pairs of its other side too", async () => {
  const side = (id: number, transferId: number) => txn(id, { transferId, transferAccountId: 2 });
  await open([
    [side(1, 10), side(2, 20)],
    [side(3, 10), side(4, 20)],
    [side(5, 30), side(6, 40)],
  ]);
  const saving = later<never>();
  vi.mocked(deleteTransfer).mockReturnValue(saving.promise);
  holdReload();
  press(1, 2, "Delete");
  await waitFor(() => expect(locked(3, 4)).toBe(true));
  expect(locked(5, 6)).toBe(false);
  await act(async () => saving.resolve(undefined as never));
  await waitFor(() => expect(card(1, 2)).toBeNull());
  expect(card(3, 4)).toBeNull();
});

it("Edit holds its pair while the form is open, and after a save until the reload", async () => {
  await open([
    [txn(1), txn(2)],
    [txn(2), txn(3)],
  ]);
  press(1, 2, "Edit");
  await waitFor(() => expect(sheet).toHaveBeenCalled());
  expect([locked(1, 2), locked(2, 3)]).toEqual([true, false]);
  await act(async () => sheet.mock.lastCall![0].onClose());
  expect(locked(1, 2)).toBe(false);
  await waitFor(() => expect(button(1, 2, "Edit")).toHaveFocus());

  sheet.mockClear();
  press(1, 2, "Edit");
  await waitFor(() => expect(sheet).toHaveBeenCalled());
  const reload = holdReload();
  await act(async () => {
    sheet.mock.lastCall![0].onSaved();
    sheet.mock.lastCall![0].onClose();
  });
  expect(locked(1, 2)).toBe(true);
  await act(async () => reload.resolve(answer([[txn(1), txn(2)]])));
  await waitFor(() => expect(locked(1, 2)).toBe(false));
});

it("opens one form at a time, and leaves no pair locked behind it", async () => {
  await open([
    [txn(1), txn(2)],
    [txn(3), txn(4)],
  ]);
  const read = later<never>();
  vi.mocked(getTransaction).mockReturnValue(read.promise);
  press(1, 2, "Edit");
  press(3, 4, "Edit");
  await act(async () => read.resolve({ ...txn(1), tags: [] } as never));
  await waitFor(() => expect(sheet).toHaveBeenCalled());
  expect([locked(1, 2), locked(3, 4)]).toEqual([true, false]);
  await act(async () => sheet.mock.lastCall![0].onClose());
  expect([locked(1, 2), locked(3, 4)]).toEqual([false, false]);
  sheet.mockClear();
  press(3, 4, "Edit");
  await waitFor(() => expect(sheet).toHaveBeenCalled());
});

it("keeps the locks when Review is left and opened again", async () => {
  const pairs: Two[] = [
    [txn(1), txn(2)],
    [txn(3), txn(4)],
    [txn(5), txn(6)],
  ];
  await open(pairs);
  const saving = later<void>();
  const failing = later<never>();
  vi.mocked(dismissDuplicatePair).mockReturnValue(saving.promise);
  vi.mocked(deleteTransaction).mockReturnValue(failing.promise);
  press(1, 2, "Not a duplicate");
  press(3, 4, "Delete");
  await waitFor(() => expect(deleteTransaction).toHaveBeenCalled());
  goTo("other");
  expect(card(1, 2)).toBeNull();
  goTo("review");
  await waitFor(() => expect(card(1, 2)).not.toBeNull());
  expect([locked(1, 2), locked(3, 4), locked(5, 6)]).toEqual([true, true, false]);
  expect(spinning()).toEqual([button(1, 2, "Not a duplicate"), button(3, 4, "Delete")]);
  await act(async () => failing.reject(new Error("no")));
  await waitFor(() => expect(locked(3, 4)).toBe(false));
  holdReload();
  await act(async () => saving.resolve());
  await waitFor(() => expect(card(1, 2)).toBeNull());
  // The next pair moved up here too.
  fireEvent.click(button(3, 4, "Not a duplicate"), { detail: 1 });
  expect(dismissDuplicatePair).toHaveBeenCalledTimes(1);
});

it("does not bring back a pair whose choice was saved on another page", async () => {
  const client = await open([
    [txn(1), txn(2)],
    [txn(3), txn(4)],
  ]);
  const saving = later<void>();
  vi.mocked(dismissDuplicatePair).mockReturnValue(saving.promise);
  press(1, 2, "Not a duplicate");
  const old = holdReload();
  act(() => void client.invalidateQueries({ queryKey: ["review", 1] }));
  goTo("other");
  const fresh = holdReload();
  await act(async () => saving.resolve());
  await act(async () => old.resolve(answer([[txn(1), txn(2)]])));
  await act(async () => fresh.resolve(answer([[txn(3), txn(4)]])));
  goTo("review");
  await waitFor(() => expect(card(3, 4)).not.toBeNull());
  expect(card(1, 2)).toBeNull();
  expect(locked(3, 4)).toBe(false);
});

it("keeps a merge's lock when Review is left, until it fails", async () => {
  await open([[txn(1), txn(2)]]);
  const saving = later<never>();
  vi.mocked(mergeRows).mockReturnValue(saving.promise);
  press(1, 2, "Keep this");
  fireEvent.click(
    await within(await screen.findByRole("dialog")).findByRole("button", { name: "Merge" }),
  );
  await waitFor(() => expect(mergeRows).toHaveBeenCalled());
  goTo("other");
  goTo("review");
  await waitFor(() => expect(card(1, 2)).not.toBeNull());
  expect(locked(1, 2)).toBe(true);
  await act(async () => saving.reject(new Error("no")));
  await waitFor(() => expect(locked(1, 2)).toBe(false));
});

it("lets go of an edit when Review is left, unless it is being saved", async () => {
  await open([[txn(1), txn(2)]]);
  // Before the form has opened.
  const read = later<never>();
  vi.mocked(getTransaction).mockReturnValueOnce(read.promise);
  press(1, 2, "Edit");
  goTo("other");
  await act(async () => read.resolve({ ...txn(1), tags: [] } as never));
  goTo("review");
  await waitFor(() => expect(card(1, 2)).not.toBeNull());
  expect(locked(1, 2)).toBe(false);
  // With the form open.
  press(1, 2, "Edit");
  await waitFor(() => expect(sheet).toHaveBeenCalled());
  goTo("other");
  await act(async () => {});
  goTo("review");
  await waitFor(() => expect(card(1, 2)).not.toBeNull());
  expect(locked(1, 2)).toBe(false);
  // While it is being saved.
  sheet.mockClear();
  press(1, 2, "Edit");
  await waitFor(() => expect(sheet).toHaveBeenCalled());
  const saving = later<object>();
  act(() => void sheet.mock.lastCall![0].sendEdit(() => saving.promise));
  goTo("other");
  await act(async () => {});
  goTo("review");
  await waitFor(() => expect(card(1, 2)).not.toBeNull());
  expect(locked(1, 2)).toBe(true);
  await act(async () => saving.resolve({}));
  await waitFor(() => expect(locked(1, 2)).toBe(false));
});

it("Mark all holds its own group, and waits for a choice in it", async () => {
  await open(
    [
      [txn(1), txn(2)],
      [txn(3), txn(4)],
    ],
    [[txn(5), txn(6)]],
  );
  const all = (i: number) =>
    screen.getAllByRole("button", { name: "Mark all as not duplicates" })[i];
  const one = later<void>();
  vi.mocked(dismissDuplicatePair).mockReturnValueOnce(one.promise);
  press(1, 2, "Not a duplicate");
  await waitFor(() => expect(all(0)).toBeDisabled());
  expect(all(1)).toBeEnabled();
  await act(async () => one.reject(new Error("no")));
  await waitFor(() => expect(all(0)).toBeEnabled());

  const saving = later<{ dismissed: number }>();
  vi.mocked(dismissAllDuplicatePairs).mockReturnValue(saving.promise);
  holdReload();
  fireEvent.click(all(0));
  await waitFor(() => expect(locked(1, 2)).toBe(true));
  expect([locked(3, 4), locked(5, 6)]).toEqual([true, false]);
  expect(spinning()).toEqual([all(0)]);
  await act(async () => saving.resolve({ dismissed: 2 }));
  expect(await screen.findByText("Dismissed 2 pair(s)")).toBeTruthy();
  await waitFor(() => expect(card(1, 2)).toBeNull());
  expect(card(3, 4)).toBeNull();
  expect(card(5, 6)).not.toBeNull();
});

/** The AI flags each pair of these ids as a double charge at the shop named. */
function flagDoubles(...rows: [number, number, string][]) {
  vi.mocked(getAISettings).mockResolvedValue({
    enabled: true,
    hasKey: true,
    baseUrl: "http://ai.test",
    model: "m",
    features: { unusual: true },
    walletsOff: [],
  } as never);
  const flag = ([otherId, transactionId, payee]: [number, number, string]) => ({
    id: transactionId,
    transactionId,
    otherId,
    accountId: 1,
    date: "2026-03-02",
    otherDate: "2026-03-01",
    payee,
    amount: 1000,
    currency: { symbol: "$", fracDigits: 2, decimalChar: ".", groupChar: "," },
    kind: "double",
    usual: 0,
    payments: 0,
  });
  vi.mocked(getAIUnusual).mockResolvedValue({
    body: "",
    model: "m",
    feedback: 0,
    createdAt: "",
    rows: rows.map(flag),
  } as never);
}

it("shares the lock with the AI's double charge, and both leave together", async () => {
  flagDoubles([1, 2, "Shop"]);
  await open([[txn(1), txn(2)]]);
  const name = /^Not a duplicate.*Shop|Shop.*not a duplicate/i;
  const inBox = await screen.findByRole("button", { name });
  const saving = later<void>();
  vi.mocked(dismissDuplicatePair).mockReturnValue(saving.promise);
  holdReload();
  vi.mocked(getAIUnusual).mockReturnValue(later<never>().promise);
  fireEvent.click(inBox);
  await waitFor(() => expect(locked(1, 2)).toBe(true));
  expect(inBox).toBeDisabled();
  await act(async () => saving.resolve());
  await waitFor(() => expect(card(1, 2)).toBeNull());
  expect(screen.queryByRole("button", { name })).toBeNull();
});

it("gives the focus back to the AI's button when its choice fails", async () => {
  flagDoubles([1, 2, "Shop"]);
  await open([[txn(1), txn(2)]]);
  const inBox = await screen.findByRole("button", {
    name: /not a duplicate.*Shop|Shop.*not a duplicate/i,
  });
  const saving = later<void>();
  vi.mocked(dismissDuplicatePair).mockReturnValue(saving.promise);
  inBox.focus();
  fireEvent.click(inBox);
  await waitFor(() => expect(inBox).toBeDisabled());
  // A browser takes the focus from a button that is off.
  inBox.blur();
  await act(async () => saving.reject(new Error("no")));
  await waitFor(() => expect(inBox).toBeEnabled());
  await waitFor(() => expect(inBox).toHaveFocus());
});

it("ignores a mouse click in the AI's box just after its row has moved up", async () => {
  flagDoubles([1, 2, "Shop"], [3, 4, "Cafe"]);
  await open([
    [txn(1), txn(2)],
    [txn(3), txn(4)],
  ]);
  const inBox = (payee: string) =>
    screen.getByRole("button", {
      name: new RegExp(`not a duplicate.*${payee}|${payee}.*not a duplicate`, "i"),
    });
  await waitFor(() => inBox("Shop"));
  vi.mocked(dismissDuplicatePair).mockResolvedValue(undefined);
  holdReload();
  vi.mocked(getAIUnusual).mockReturnValue(later<never>().promise);
  fireEvent.click(inBox("Shop"));
  await waitFor(() => expect(card(1, 2)).toBeNull());
  fireEvent.click(inBox("Cafe"), { detail: 2 });
  expect(dismissDuplicatePair).toHaveBeenCalledTimes(1);
  await new Promise((r) => setTimeout(r, 550));
  fireEvent.click(inBox("Cafe"), { detail: 1 });
  await waitFor(() => expect(dismissDuplicatePair).toHaveBeenCalledTimes(2));
});

it("moves the focus to the next pair, then the one before, then the title", async () => {
  await open([
    [txn(1), txn(2)],
    [txn(3), txn(4)],
    [txn(5), txn(6)],
  ]);
  vi.mocked(dismissDuplicatePair).mockResolvedValue(undefined);
  holdReload();
  press(3, 4, "Not a duplicate");
  await waitFor(() => expect(card(5, 6)).toHaveFocus());
  expect(card(5, 6)).toHaveAccessibleName("Pair of 2026-03-05 and 2026-03-06");
  press(5, 6, "Not a duplicate");
  await waitFor(() => expect(card(1, 2)).toHaveFocus());
  press(1, 2, "Not a duplicate");
  await waitFor(() => expect(screen.getByTestId("review-done")).toHaveFocus());
});

it("leaves the focus alone when the reader has moved on", async () => {
  await open([
    [txn(1), txn(2)],
    [txn(3), txn(4)],
    [txn(5), txn(6)],
  ]);
  const saving = later<void>();
  vi.mocked(dismissDuplicatePair).mockReturnValue(saving.promise);
  holdReload();
  press(1, 2, "Not a duplicate");
  await waitFor(() => expect(locked(1, 2)).toBe(true));
  button(5, 6, "Edit").focus();
  await act(async () => saving.resolve());
  await waitFor(() => expect(card(1, 2)).toBeNull());
  expect(button(5, 6, "Edit")).toHaveFocus();
});

it("ignores a mouse click just after a pair has moved up, but not the keyboard's", async () => {
  await open([
    [txn(1), txn(2)],
    [txn(3), txn(4)],
  ]);
  vi.mocked(dismissDuplicatePair).mockResolvedValue(undefined);
  holdReload();
  press(1, 2, "Not a duplicate");
  await waitFor(() => expect(card(1, 2)).toBeNull());
  fireEvent.click(button(3, 4, "Not a duplicate"), { detail: 2 });
  expect(dismissDuplicatePair).toHaveBeenCalledTimes(1);
  await new Promise((r) => setTimeout(r, 550));
  fireEvent.click(button(3, 4, "Not a duplicate"), { detail: 1 });
  await waitFor(() => expect(dismissDuplicatePair).toHaveBeenCalledTimes(2));
});
