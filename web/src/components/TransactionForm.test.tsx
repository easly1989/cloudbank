import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import {
  ApiError,
  createTemplate,
  createTransaction,
  createTransfer,
  getTransfer,
  listCategories,
  listPayees,
  updateTransaction,
  updateTransfer,
  type Account,
  type Template,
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
      tags: ["holiday", "shared"],
    } as never),
  ),
  createTemplate: vi.fn(() => Promise.resolve({ id: 3 } as never)),
  createTransaction: vi.fn(),
  createTransfer: vi.fn(),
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
  vi.mocked(createTransfer)
    .mockReset()
    .mockResolvedValue({ id: 9, txnFromId: 7, txnToId: 8, fromAccountId: 1 } as never);
  vi.mocked(updateTransaction)
    .mockReset()
    .mockImplementation((_w, _id, _b, known) => refuse(known));
  vi.mocked(updateTransfer)
    .mockReset()
    .mockImplementation((_w, _id, _b, known) => refuse(known));
});

/** Opens the real sheet; `yes` is the answer to the register's question. */
function open(
  yes: boolean | null,
  {
    transfer = false,
    copy = false,
    asking = false,
    fresh = false,
    row = listed,
    duplicate = null as Transaction | null,
    templates = [] as Template[],
  } = {},
) {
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
                editing={transfer || copy || fresh ? null : row}
                duplicate={duplicate}
                editingTransferId={transfer ? 9 : null}
                duplicateTransferId={copy ? 9 : null}
                onSaved={() => {}}
                templates={templates}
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

// A split whose lines do not all go the same way as its total: a paycheck with
// its taxes, a purchase with a refund.
const split = (amount: number, lines: number[]) => ({
  ...listed,
  amount,
  isSplit: true,
  splits: lines.map((line, i) => ({ categoryId: i + 1, amount: line })),
});
const paycheck = split(70000, [90000, 10000, -20000, -10000]);
const purchase = split(-4000, [-5000, 1000]);
const lineAmounts = async () =>
  (await screen.findAllByPlaceholderText("Amount")).map((x) => (x as HTMLInputElement).value);

it.each([
  ["an income", paycheck, ["900.00", "100.00", "-200.00", "-100.00"]],
  ["an expense", purchase, ["50.00", "-10.00"]],
])("edits the lines of %s that go both ways, and saves them unchanged", async (_, row, shown) => {
  open(null, { row });
  expect(await lineAmounts()).toEqual(shown);
  await save();
  await waitFor(() => expect(updateTransaction).toHaveBeenCalledTimes(1));
  const body = vi.mocked(updateTransaction).mock.calls[0][2];
  expect([body.amount, body.splits]).toEqual([row.amount, row.splits]);
});

it("keeps the minus sign of a split's lines in a copy", async () => {
  open(null, { fresh: true, duplicate: purchase });
  expect(await lineAmounts()).toEqual(["50.00", "-10.00"]);
});

it("keeps the minus sign of a split's lines from a template", async () => {
  const template = { ...paycheck, name: "Paycheck", isTransfer: false } as unknown as Template;
  open(null, { fresh: true, templates: [template] });
  fireEvent.click(await screen.findByRole("button", { name: "Templates" }));
  fireEvent.click(await screen.findByText("Paycheck"));
  expect(await lineAmounts()).toEqual(["900.00", "100.00", "-200.00", "-100.00"]);
});

it("saves no template from a split whose lines do not add up", async () => {
  open(null, { fresh: true, duplicate: split(-4000, [-5000, 500]) });
  fireEvent.click(await screen.findByRole("button", { name: "Templates" }));
  expect(await screen.findByRole("menuitem", { name: "Save as template" })).toBeDisabled();
});

// A split with a note on each line. The form does not show the notes, so it has
// to hand them back.
const noted = {
  ...listed,
  isSplit: true,
  splits: [
    { categoryId: 1, amount: -1000, memo: "Soup" },
    { categoryId: 2, amount: -250, memo: "Coffee" },
  ],
};
const notes = (body: { splits?: { memo?: string }[] }) => body.splits?.map((s) => s.memo);

it("keeps the notes of a split's lines in an edit", async () => {
  open(null, { row: noted });
  const [, second] = await screen.findAllByPlaceholderText("Amount");
  fireEvent.change(second, { target: { value: "3.50" } });
  fireEvent.change(screen.getByDisplayValue("12.50"), { target: { value: "13.50" } });
  await save();
  await waitFor(() => expect(updateTransaction).toHaveBeenCalledTimes(1));
  expect(vi.mocked(updateTransaction).mock.calls[0][2].splits).toEqual([
    noted.splits[0],
    { categoryId: 2, amount: -350, memo: "Coffee" },
  ]);
});

it("takes a removed line's note away with it", async () => {
  open(null, { row: noted });
  const [first] = await screen.findAllByRole("button", { name: "Remove this split line" });
  fireEvent.click(first);
  fireEvent.change(screen.getByDisplayValue("12.50"), { target: { value: "2.50" } });
  await save();
  await waitFor(() => expect(updateTransaction).toHaveBeenCalledTimes(1));
  expect(notes(vi.mocked(updateTransaction).mock.calls[0][2])).toEqual(["Coffee"]);
});

it("keeps the notes of a split's lines in a copy", async () => {
  open(null, { fresh: true, duplicate: noted });
  await save();
  await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
  expect(notes(vi.mocked(createTransaction).mock.calls[0][1])).toEqual(["Soup", "Coffee"]);
});

it("keeps the notes of a split's lines from a template", async () => {
  const template = { ...noted, name: "Lunch out", isTransfer: false } as unknown as Template;
  open(null, { fresh: true, templates: [template] });
  fireEvent.click(await screen.findByRole("button", { name: "Templates" }));
  fireEvent.click(await screen.findByText("Lunch out"));
  await screen.findAllByPlaceholderText("Amount");
  await save();
  await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
  expect(notes(vi.mocked(createTransaction).mock.calls[0][1])).toEqual(["Soup", "Coffee"]);
});

it("keeps the notes of a split's lines in a template saved from it", async () => {
  vi.spyOn(window, "prompt").mockReturnValueOnce("Lunch out");
  open(null, { fresh: true, duplicate: noted });
  fireEvent.click(await screen.findByRole("button", { name: "Templates" }));
  fireEvent.click(await screen.findByText("Save as template"));
  await waitFor(() => expect(createTemplate).toHaveBeenCalledTimes(1));
  expect(notes(vi.mocked(createTemplate).mock.calls[0][1])).toEqual(["Soup", "Coffee"]);
});

/** The Tags field, under More details unless the transfer opened it. */
async function tagsField() {
  const more = await screen.findByRole("button", { name: /More details/ });
  if (more.getAttribute("aria-expanded") === "false") fireEvent.click(more);
  const field = await screen.findByLabelText("Tags", { selector: "input" });
  // It takes the focus only once More details has opened.
  await waitFor(() => {
    field.focus();
    expect(field).toHaveFocus();
  });
  return field;
}

// The field takes typing only while it has the focus, which tagsField gave it.
const addTag = (field: HTMLElement, name: string) => {
  fireEvent.change(field, { target: { value: name } });
  fireEvent.keyDown(field, enter);
};

it("sends a new transfer's tags", async () => {
  open(null, { fresh: true });
  await screen.findByRole("radio", { name: "Transfer" });
  // Again until the accounts have arrived and To is filled in.
  await waitFor(() => {
    fireEvent.click(screen.getByRole("radio", { name: "Expense" }));
    fireEvent.click(screen.getByRole("radio", { name: "Transfer" }));
    expect(screen.getByRole("combobox", { name: /^To/ })).toHaveValue("Savings");
  });
  fireEvent.change(await screen.findByRole("textbox", { name: /^Amount/ }), {
    target: { value: "5" },
  });
  addTag(await tagsField(), "holiday");
  await save();
  await waitFor(() => expect(createTransfer).toHaveBeenCalledTimes(1));
  expect(vi.mocked(createTransfer).mock.calls[0][1].tags).toEqual(["holiday"]);
});

it.each([
  ["another field", null, undefined],
  ["the tags", "rent", ["holiday", "shared", "rent"]],
])("sends a transfer's tags only when changed: %s", async (_, tag, sentTags) => {
  open(null, { transfer: true });
  await screen.findByText("shared");
  if (tag) addTag(await tagsField(), tag);
  else
    fireEvent.change(screen.getByRole("textbox", { name: /^Amount/ }), { target: { value: "6" } });
  await save();
  await waitFor(() => expect(updateTransfer).toHaveBeenCalledTimes(1));
  expect(vi.mocked(updateTransfer).mock.calls[0][2].tags).toEqual(sentTags);
});

it("keeps the tags in a copy of a transfer", async () => {
  open(null, { copy: true });
  await screen.findByText("shared");
  await save();
  await waitFor(() => expect(createTransfer).toHaveBeenCalledTimes(1));
  expect(vi.mocked(createTransfer).mock.calls[0][1].tags).toEqual(["holiday", "shared"]);
});

it("does not save an edit before the transfer has arrived", async () => {
  vi.mocked(getTransfer).mockReturnValueOnce(new Promise(() => {}));
  open(null, { transfer: true });
  fireEvent.change(await screen.findByRole("textbox", { name: /^Amount/ }), {
    target: { value: "5" },
  });
  const to = screen.getByRole("combobox", { name: /^To/ });
  fireEvent.click(to);
  // The list of From, still there, has the same name first.
  fireEvent.click(
    (await screen.findAllByRole("option", { name: "Savings", hidden: true })).at(-1)!,
  );
  expect(to).toHaveValue("Savings");
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
});

// The templates a new entry can start from (#1076). jsdom has no layout, so the
// menu counts as hidden once it is placed: its items are looked up as such.
const menuItem = (name: string) => screen.queryByRole("menuitem", { name, hidden: true });
const template = (id: number, name: string) =>
  ({
    id,
    name,
    accountId: 1,
    amount: -900,
    paymentMode: 0,
    status: 0,
    info: "",
    memo: `Memo of ${name}`,
    tags: [],
    isSplit: false,
    isTransfer: false,
  }) as unknown as Template;

async function openTemplates() {
  open(null, { fresh: true, templates: [template(1, "Rent"), template(2, "Café lunch")] });
  fireEvent.click(await screen.findByRole("button", { name: "Templates" }));
  return screen.findByRole("searchbox", { name: "Find a template" });
}

it("finds a template by part of its name, accents or not, and fills it in", async () => {
  const find = await openTemplates();
  expect(menuItem("Rent")).toBeInTheDocument();
  fireEvent.change(find, { target: { value: "cafe" } });
  expect(menuItem("Rent")).toBeNull();
  fireEvent.click(menuItem("Café lunch")!);
  expect(await screen.findByDisplayValue("Memo of Café lunch")).toBeInTheDocument();
});

it("says when no template matches, and keeps Save as template", async () => {
  const find = await openTemplates();
  fireEvent.change(find, { target: { value: "zzz" } });
  expect(screen.getByText("No template matches.")).toBeInTheDocument();
  expect(menuItem("Save as template")).toBeInTheDocument();
});

it("announces that no template matches", async () => {
  const find = await openTemplates();
  // The region is there before its text, or nothing is announced.
  const status = find.closest("[data-menu-dropdown]")!.querySelector("[role=status]");
  expect(status).toBeEmptyDOMElement();
  fireEvent.change(find, { target: { value: "zzz" } });
  expect(status).toHaveTextContent("No template matches.");
});

// Typing highlights the top match, so Tab picks it on the way out (#1045).
it("picks the payee, the category and a split line's category with Tab", async () => {
  vi.mocked(listPayees).mockResolvedValueOnce([{ id: 3, name: "Corner shop" }] as never);
  vi.mocked(listCategories).mockResolvedValueOnce([
    { id: 4, name: "Food" },
    { id: 5, name: "Groceries", parentId: 4 },
  ] as never);
  open(null, { fresh: true });
  const pick = async (box: HTMLElement, text: string, label: RegExp) => {
    box.focus();
    fireEvent.change(box, { target: { value: text } });
    await waitFor(() =>
      expect(document.querySelector("[data-combobox-selected]")).toHaveTextContent(label),
    );
    fireEvent.keyDown(box, { key: "Tab", code: "Tab" });
    await waitFor(() => expect((box as HTMLInputElement).value).toMatch(label));
    box.blur();
    expect((box as HTMLInputElement).value).toMatch(label);
  };
  await pick(await screen.findByRole("combobox", { name: "Payee" }), "cor", /Corner shop/);
  await pick(screen.getByRole("combobox", { name: /^Category/ }), "gro", /Food › Groceries/);
  const more = screen.queryByRole("button", { name: /More details/ });
  if (more?.getAttribute("aria-expanded") === "false") fireEvent.click(more);
  fireEvent.click(await screen.findByRole("switch", { name: /Split/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Add split line" }));
  const lines = await screen.findAllByRole("combobox", { name: "Category" });
  await pick(lines.at(-1)!, "foo", /^Food$/);
  await pick(lines.at(-1)!, "food > gro", /Food › Groceries/);
  expect(createTransaction).not.toHaveBeenCalled();
});

it("picks with Enter in the open list without saving, and saves with the next Enter", async () => {
  vi.mocked(listPayees).mockResolvedValueOnce([{ id: 3, name: "Corner shop" }] as never);
  await openNew("Payee");
  const payee = screen.getByRole("combobox", { name: "Payee" });
  await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
  // Nothing matches, so nothing is highlighted: the list is still open.
  fireEvent.change(payee, { target: { value: "corx" } });
  expect(payee).toHaveAttribute("aria-expanded", "true");
  fireEvent.keyDown(payee, enter);
  fireEvent.change(payee, { target: { value: "cor" } });
  await waitFor(() =>
    expect(document.querySelector("[data-combobox-selected]")).toHaveTextContent("Corner shop"),
  );
  fireEvent.keyDown(payee, enter);
  await waitFor(() => expect(payee).toHaveValue("Corner shop"));
  expect(payee).toHaveAttribute("aria-expanded", "false");
  expect(createTransaction).not.toHaveBeenCalled();
  fireEvent.keyDown(payee, enter);
  await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
  expect(vi.mocked(createTransaction).mock.calls[0][1].payeeId).toBe(3);
});
