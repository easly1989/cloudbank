import { MantineProvider } from "@mantine/core";
import { Notifications, notifications } from "@mantine/notifications";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import { getRegisterWindow, moveTransaction, type RegisterRow } from "../api/client";
import { ConfirmContext } from "../components/confirmContext";
import { i18nReady } from "../i18n";
import { TransactionsPage } from "./TransactionsPage";

let ledger: { id: number; accountId: number; amount: number; status: number }[] = [];
const rowsOf = (account: number) =>
  ledger
    .filter((r) => r.accountId === account)
    .map((r) => ({ ...r, date: "2026-01-05", memo: `m${r.id}`, tags: [] }));

vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  listAccounts: vi.fn(() =>
    Promise.resolve(
      ["Everyday", "Savings"].map((name, i) => ({
        id: i + 1,
        name,
        initialBalance: 0,
        closed: false,
        currencyId: 1,
        currencyFracDigits: 2,
        currencyDecimalChar: ".",
        currencyGroupChar: ",",
        currencySymbol: "$",
        currencySymbolPrefix: true,
      })) as never,
    ),
  ),
  getRegisterWindow: vi.fn((_w: number, account: number) => {
    const rows = rowsOf(account);
    const sum = rows.reduce((n, r) => n + r.amount, 0);
    return Promise.resolve({
      rows,
      total: rows.length,
      offset: 0,
      hiddenNewer: 0,
      reconciledMarks: [],
      summary: { bank: 0, today: sum, future: sum, reconciled: 0 },
    } as never);
  }),
  getRegisterSelection: vi.fn((_w: number, account: number) => {
    const rows = rowsOf(account);
    return Promise.resolve({
      ids: rows.map((r) => r.id),
      amounts: rows.map((r) => r.amount),
      statuses: rows.map((r) => r.status),
      transfers: {},
      splits: [],
    });
  }),
  getTransaction: vi.fn((_w: number, id: number) =>
    Promise.resolve([...rowsOf(1), ...rowsOf(2)].find((r) => r.id === id) as never),
  ),
  moveTransaction: vi.fn((_w: number, id: number, accountId: number) => {
    ledger = ledger.map((r) => (r.id === id ? { ...r, accountId } : r));
    return Promise.resolve();
  }),
  getTransactionReview: vi.fn(() => Promise.resolve({} as never)),
  listGoals: vi.fn(() => Promise.resolve([])),
  listCurrencies: vi.fn(() => Promise.resolve([])),
  listCategories: vi.fn(() => Promise.resolve([])),
  listPayees: vi.fn(() => Promise.resolve([])),
  listTags: vi.fn(() => Promise.resolve([])),
  listTemplates: vi.fn(() => Promise.resolve([])),
}));
vi.mock("../wallet/WalletProvider", () => ({ useWallet: () => ({ currentWallet: { id: 1 } }) }));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ user: { preferences: {} } }) }));
vi.mock("./useBankLine", () => ({ useBankLine: () => ({}) }));
vi.mock("./RegisterBankRow", () => ({ RegisterBankRow: () => null }));
vi.mock("./goals/RegisterGoalsFigure", () => ({ RegisterGoalsFigure: () => null }));
vi.mock("../components/PageHeader", () => ({ PageHeader: () => null }));
vi.mock("../components/TransactionForm", () => ({ TransactionForm: () => null }));
// The ledger measures itself to draw its rows, which jsdom cannot.
vi.mock("./RegisterTable", () => ({
  RegisterTable: (p: {
    rows: RegisterRow[];
    selected: Set<number>;
    onToggleSelect: (id: number) => void;
    onMove: (r: RegisterRow) => void;
    onBulkMove?: () => void;
    bulkBar?: React.ReactNode;
  }) => (
    <div>
      {p.rows.map((r) => (
        <div key={r.id} data-testid="row">
          <input
            type="checkbox"
            aria-label={`tick ${r.id}`}
            checked={p.selected.has(r.id)}
            onChange={() => p.onToggleSelect(r.id)}
          />
          <button onClick={() => p.onMove(r)}>{`Move ${r.id}`}</button>
        </div>
      ))}
      <button onClick={p.onBulkMove}>Move picked</button>
      {p.bulkBar}
    </div>
  ),
}));

beforeAll(() => i18nReady);
beforeEach(() => {
  localStorage.clear();
  act(() => notifications.clean());
  vi.mocked(moveTransaction).mockClear();
  ledger = [1, 2, 3].map((id) => ({ id, accountId: 1, amount: -100 * id, status: 0 }));
});

async function open() {
  render(
    <MantineProvider env="test">
      <Notifications />
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter initialEntries={["/transactions"]}>
          <ConfirmContext.Provider value={() => Promise.resolve(false)}>
            <TransactionsPage />
          </ConfirmContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>
    </MantineProvider>,
  );
  await waitFor(() => expect(vi.mocked(getRegisterWindow)).toHaveBeenCalled());
  await screen.findByLabelText("tick 3");
}
const click = async (name: string) => {
  const button = await screen.findByRole("button", { name });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
};
const toSavings = async () => {
  fireEvent.click(await screen.findByRole("combobox", { name: "Move to" }));
  fireEvent.click(await screen.findByRole("option", { name: "Savings" }));
};
const shown = () => screen.queryAllByRole("checkbox").map((c) => c.getAttribute("aria-label"));

it("moves a row, says where it went, and opens that account", async () => {
  await open();
  await click("Move 2");
  await toSavings();
  await click("Move");
  expect(await screen.findByText("Moved to Savings")).toBeInTheDocument();
  await waitFor(() => expect(shown()).toEqual(["tick 1", "tick 3"]));
  await click("Open Savings");
  await waitFor(() => expect(shown()).toEqual(["tick 2"]));
});

it("moves the picked rows in the order of the page, and then nothing is picked", async () => {
  await open();
  for (const id of [3, 1]) fireEvent.click(screen.getByLabelText(`tick ${id}`));
  await click("Move to account…");
  expect(await screen.findByText("Move transaction (1 of 2)")).toBeInTheDocument();
  await toSavings();
  await click("Move");
  expect(await screen.findByText("Move transaction (2 of 2)")).toBeInTheDocument();
  await click("Skip");
  expect(await screen.findByText("Moved to Savings: 1. Skipped: 1.")).toBeInTheDocument();
  expect(vi.mocked(moveTransaction).mock.calls).toEqual([[1, 1, 2]]);
  await waitFor(() => expect(shown()).toEqual(["tick 2", "tick 3"]));
  expect(screen.getByLabelText("tick 3")).not.toBeChecked();
});

it("keeps the rows picked when none is moved", async () => {
  await open();
  fireEvent.click(screen.getByLabelText("tick 1"));
  fireEvent.click(screen.getByLabelText("tick 2"));
  await click("Move picked");
  await click("Stop here");
  await waitFor(() => expect(screen.queryByText(/Move transaction/)).toBeNull());
  expect(screen.getByLabelText("tick 1")).toBeChecked();
  expect(screen.queryByText(/Skipped/)).toBeNull();
});
