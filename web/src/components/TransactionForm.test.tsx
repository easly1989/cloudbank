import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import {
  ApiError,
  createTransaction,
  updateTransaction,
  updateTransfer,
  type Account,
  type Transaction,
} from "../api/client";
import { askReconciled } from "../askReconciled";
import { i18nReady } from "../i18n";
import { ConfirmContext, ConfirmingContext } from "./confirmContext";
import { type SendEdit, TransactionForm } from "./TransactionForm";

const account = {
  id: 1,
  name: "Everyday",
  closed: false,
  defaultPaymentMode: 0,
  currencyFracDigits: 2,
  currencyDecimalChar: ".",
  currencyGroupChar: ",",
  currencySymbol: "$",
  currencySymbolPrefix: true,
} as Account;
const listed = {
  id: 7,
  accountId: 1,
  date: "2026-01-05",
  amount: -1250,
  paymentMode: 0,
  status: 0,
  info: "",
  memo: "Lunch",
  isSplit: false,
  tags: [],
} as unknown as Transaction;

vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ user: { preferences: {} } }) }));
vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  listAccounts: vi.fn(() => Promise.resolve([account, { ...account, id: 2, name: "Savings" }])),
  listPayees: vi.fn(() => Promise.resolve([])),
  listCategories: vi.fn(() => Promise.resolve([])),
  listTags: vi.fn(() => Promise.resolve([])),
  listVehicles: vi.fn(() => Promise.resolve([])),
  getAISettings: vi.fn(() => Promise.resolve({} as never)),
  getTransfer: vi.fn(() =>
    Promise.resolve({
      id: 9,
      fromAccountId: 1,
      toAccountId: 2,
      date: "2026-01-05",
      fromAmount: 500,
      toAmount: 500,
      memo: "",
      status: 0,
      txnFromId: 7,
      txnToId: 8,
    } as never),
  ),
  createTransaction: vi.fn(),
  updateTransaction: vi.fn(),
  updateTransfer: vi.fn(),
}));

// The row was reconciled elsewhere while the sheet was open: refused when the
// edit says that it knows of none.
const refuse = (known?: number) =>
  known === 0
    ? Promise.reject(new ApiError(409, "no", "touches_reconciled", { count: 1, accounts: [] }))
    : Promise.resolve({ id: 7, txnFromId: 7, txnToId: 8, fromAccountId: 1 } as never);

beforeAll(async () => {
  // jsdom has no scrolling; the status list scrolls to its picked option.
  Element.prototype.scrollIntoView = () => {};
  await i18nReady;
});
beforeEach(() => {
  vi.mocked(createTransaction)
    .mockReset()
    .mockResolvedValue({ id: 8 } as never);
  vi.mocked(updateTransaction)
    .mockReset()
    .mockImplementation((_w, _id, _b, known) => refuse(known));
  vi.mocked(updateTransfer)
    .mockReset()
    .mockImplementation((_w, _id, _b, known) => refuse(known));
});

/** Opens the real sheet; `yes` is the answer to the register's question. */
function open(yes: boolean | null, { transfer = false, asking = false, fresh = false } = {}) {
  const unreconciles = vi.fn();
  const onClose = vi.fn();
  const sendEdit: SendEdit = (edit, picked) =>
    askReconciled(edit, () => {
      unreconciles(picked);
      return Promise.resolve(!!yes);
    });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineProvider>
        <ConfirmContext.Provider value={() => Promise.resolve(false)}>
          <ConfirmingContext.Provider value={asking}>
            <MemoryRouter>
              <TransactionForm
                opened
                onClose={onClose}
                walletId={1}
                account={account}
                editing={transfer || fresh ? null : listed}
                editingTransferId={transfer ? 9 : null}
                onSaved={() => {}}
                templates={[]}
                onTemplateSaved={() => {}}
                {...(yes === null ? {} : { sendEdit })}
              />
            </MemoryRouter>
          </ConfirmingContext.Provider>
        </ConfirmContext.Provider>
      </MantineProvider>
    </QueryClientProvider>,
  );
  return { unreconciles, onClose };
}
const save = async () => {
  const button = await screen.findByRole("button", { name: "Save" });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
};
// The status and the count each request carried.
const sent = () => vi.mocked(updateTransaction).mock.calls.map((c) => [c[2].status, c[3]]);

it("keeps a row reconciled elsewhere reconciled when its status was not touched", async () => {
  const { unreconciles, onClose } = open(true);
  await save();
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(unreconciles.mock.calls).toEqual([[false]]);
  expect(sent()).toEqual([
    [0, 0],
    [2, 1],
  ]);
});

it.each([
  ["Cleared", 1, true],
  ["Reconciled", 2, false],
])("saves the status picked, %s, and says if it unreconciles", async (name, status, says) => {
  const { unreconciles, onClose } = open(true);
  fireEvent.click(await screen.findByRole("combobox", { name: "Status" }));
  fireEvent.click(await screen.findByText(name));
  await save();
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(unreconciles.mock.calls).toEqual([[says]]);
  expect(sent()).toEqual([
    [status, 0],
    [status, 1],
  ]);
});

it("stays open, with nothing more sent, after a no", async () => {
  const { unreconciles, onClose } = open(false);
  await save();
  await waitFor(() => expect(unreconciles).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
  expect(onClose).not.toHaveBeenCalled();
  expect(sent()).toEqual([[0, 0]]);
});

it("sends a transfer's edit the same way", async () => {
  const { onClose } = open(true, { transfer: true });
  await save();
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(vi.mocked(updateTransfer).mock.calls.map((c) => [c[1], c[3]])).toEqual([
    [9, 0],
    [9, 1],
  ]);
});

it("sends an edit as it is where nothing asks, as in Review", async () => {
  const { onClose } = open(null);
  await save();
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(sent()).toEqual([[0, undefined]]);
});

it.each([false, true])("closes on Escape unless a question is asked: %s", async (asking) => {
  const { onClose } = open(true, { asking });
  await screen.findByRole("button", { name: "Save" });
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await new Promise((done) => setTimeout(done, 20));
  expect(onClose).toHaveBeenCalledTimes(asking ? 0 : 1);
});

// The pick lists that are not searched: closed, they open on Enter (#1021).
const lists = ["Account", "Status", "Payment"];
const enter = { key: "Enter", code: "Enter" };

/** A new entry with an amount, and the focus on one of its lists. */
async function openNew(name: string) {
  const { onClose } = open(null, { fresh: true });
  const amount = await screen.findByRole("textbox", { name: /^Amount/ });
  fireEvent.change(amount, { target: { value: "12.50" } });
  const more = screen.queryByRole("button", { name: /More details/ });
  if (more?.getAttribute("aria-expanded") === "false") fireEvent.click(more);
  const list = await screen.findByRole("combobox", { name });
  list.focus();
  return { list, amount, onClose };
}

it.each(lists)("saves and starts another on Shift+Enter from a closed %s", async (name) => {
  const { list, amount, onClose } = await openNew(name);
  fireEvent.keyDown(list, { ...enter, shiftKey: true });
  await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
  expect(list).toHaveAttribute("aria-expanded", "false");
  await waitFor(() => expect(amount).toHaveValue(""));
  expect(onClose).not.toHaveBeenCalled();
});

it.each(lists)("opens a closed %s on Enter, and saves nothing", async (name) => {
  const { list } = await openNew(name);
  fireEvent.keyDown(list, enter);
  await waitFor(() => expect(list).toHaveAttribute("aria-expanded", "true"));
  expect(createTransaction).not.toHaveBeenCalled();
});

it("picks the option on Shift+Enter in an open list, and saves nothing", async () => {
  const { list } = await openNew("Status");
  fireEvent.click(list);
  await screen.findByText("Cleared");
  fireEvent.keyDown(list, { key: "ArrowDown", code: "ArrowDown" });
  fireEvent.keyDown(list, { ...enter, shiftKey: true });
  await waitFor(() => expect(list).toHaveAttribute("aria-expanded", "false"));
  expect(list).toHaveValue("Cleared");
  expect(createTransaction).not.toHaveBeenCalled();
});

it("takes a split's amount typed one key at a time", async () => {
  open(null, { fresh: true });
  await screen.findByRole("button", { name: "Save" });
  const more = screen.getByRole("button", { name: /More details/ });
  if (more.getAttribute("aria-expanded") === "false") fireEvent.click(more);
  fireEvent.click(await screen.findByRole("switch", { name: /Split/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Add split line" }));
  const amount = await screen.findByPlaceholderText("Amount");
  for (const value of ["2", "20", "205", "205.", "205.4", "205.40"]) {
    fireEvent.change(amount, { target: { value } });
    expect(amount).toHaveValue(value);
  }
});
