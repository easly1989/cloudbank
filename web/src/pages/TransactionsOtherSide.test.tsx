import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import { getRegisterWindow, getTransfer, type RegisterRow } from "../api/client";
import { ConfirmContext } from "../components/confirmContext";
import { i18nReady } from "../i18n";
import { notifyError } from "../notifyError";
import { savedFiltersKey } from "./registerFilterModel";
import { TransactionsPage } from "./TransactionsPage";

// One transfer, 7: row 11 in Everyday (1) and row 22 in Savings (2).
const account = (id: number, name: string) => ({
  id,
  name,
  initialBalance: 0,
  closed: false,
  currencyFracDigits: 2,
  currencyDecimalChar: ".",
  currencyGroupChar: ",",
  currencySymbol: "$",
  currencySymbolPrefix: true,
});

vi.mock("../notifyError", () => ({ notifyError: vi.fn() }));
vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  listAccounts: vi.fn(() =>
    Promise.resolve([account(1, "Everyday"), account(2, "Savings")] as never),
  ),
  getRegisterWindow: vi.fn((_w: number, accountId: number) =>
    Promise.resolve({
      rows: [
        accountId === 1
          ? { id: 11, accountId: 1, amount: -5000, status: 0, transferId: 7, transferAccountId: 2 }
          : { id: 22, accountId: 2, amount: 5000, status: 0, transferId: 7, transferAccountId: 1 },
      ].map((r) => ({ ...r, tags: [] })),
      total: 1,
      offset: 0,
      hiddenNewer: 0,
      reconciledMarks: [],
      summary: { bank: 0, today: 0, future: 0, reconciled: 0 },
    } as never),
  ),
  getTransfer: vi.fn(),
  getTransactionReview: vi.fn(() => Promise.resolve({} as never)),
  listGoals: vi.fn(() => Promise.resolve([])),
  listCurrencies: vi.fn(() => Promise.resolve([])),
  listCategories: vi.fn(() => Promise.resolve([])),
  listPayees: vi.fn(() => Promise.resolve([])),
  listTags: vi.fn(() => Promise.resolve([])),
  listTemplates: vi.fn(() => Promise.resolve([])),
}));
vi.mock("../wallet/WalletProvider", () => ({
  useWallet: () => ({ currentWallet: { id: 1 } }),
}));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ user: { preferences: {} } }) }));
vi.mock("./useBankLine", () => ({ useBankLine: () => ({}) }));
vi.mock("./RegisterBankRow", () => ({ RegisterBankRow: () => null }));
vi.mock("./goals/RegisterGoalsFigure", () => ({ RegisterGoalsFigure: () => null }));
vi.mock("../components/PageHeader", () => ({
  PageHeader: ({ title }: { title: ReactNode }) => <div>{title}</div>,
}));
// The ledger measures itself to draw its rows, which jsdom cannot.
vi.mock("./RegisterTable", () => ({
  RegisterTable: (p: {
    rows: RegisterRow[];
    landOnId?: number | null;
    onOtherSide: (r: RegisterRow) => void;
  }) => (
    <div>
      <output data-testid="land">{p.landOnId ?? "none"}</output>
      {p.rows.map((r) => (
        <button key={r.id} onClick={() => p.onOtherSide(r)}>{`other side of ${r.id}`}</button>
      ))}
    </div>
  ),
}));

function Address() {
  const { search } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="address">{search}</output>
      <button onClick={() => navigate(-1)}>browser back</button>
      <button onClick={() => navigate("/transactions?account=2")}>a link to Savings</button>
    </>
  );
}

const open = (address: string) =>
  render(
    <MantineProvider>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ConfirmContext.Provider value={() => Promise.resolve(true)}>
          <MemoryRouter initialEntries={[address]}>
            <TransactionsPage />
            <Address />
          </MemoryRouter>
        </ConfirmContext.Provider>
      </QueryClientProvider>
    </MantineProvider>,
  );
const press = async (name: string) => {
  const button = await screen.findByRole("button", { name });
  await act(async () => void fireEvent.click(button));
};
const address = () =>
  Object.fromEntries(new URLSearchParams(screen.getByTestId("address").textContent ?? ""));
const landsOn = (id: string) =>
  waitFor(() => expect(screen.getByTestId("land").textContent).toBe(id));

beforeAll(async () => {
  await i18nReady;
});
beforeEach(() => {
  localStorage.clear();
  vi.mocked(notifyError).mockClear();
  vi.mocked(getRegisterWindow).mockClear();
  vi.mocked(getTransfer).mockReset();
  vi.mocked(getTransfer).mockResolvedValue({
    id: 7,
    fromAccountId: 1,
    toAccountId: 2,
    txnFromId: 11,
    txnToId: 22,
  } as never);
});

it("opens the other account on the matching entry, and comes back from there", async () => {
  open("/transactions");
  await press("other side of 11");
  await screen.findByRole("button", { name: "other side of 22" });
  await landsOn("22");
  expect(address()).toEqual({ account: "2", txn: "22" });

  await press("other side of 22");
  await screen.findByRole("button", { name: "other side of 11" });
  await landsOn("11");
});

it("lands without filters, and Back brings back the account, the row and its filters", async () => {
  localStorage.setItem(savedFiltersKey(1), "xf=only");
  // No account in the address: it was the first one, or picked from the title.
  open("/transactions?xf=only");
  await press("other side of 11");
  await landsOn("22");
  expect(address()).toEqual({ account: "2", txn: "22" });
  expect(localStorage.getItem(savedFiltersKey(1))).toBe("xf=only");

  await press("browser back");
  await screen.findByRole("button", { name: "other side of 11" });
  await landsOn("11");
  expect(address()).toEqual({ account: "1", txn: "11", xf: "only" });
});

it("stays where it is and says why when the other side cannot be read", async () => {
  vi.mocked(getTransfer).mockRejectedValue(new Error("gone"));
  open("/transactions?account=1");
  await press("other side of 11");
  await waitFor(() => expect(notifyError).toHaveBeenCalled());
  expect(address()).toEqual({ account: "1" });
  expect(screen.getByRole("button", { name: "other side of 11" })).toBeTruthy();
});

it("picking an account by its name leaves the row it had landed on", async () => {
  open("/transactions?account=1");
  await press("other side of 11");
  await landsOn("22");
  fireEvent.click(await screen.findByRole("button", { name: /^Account:\s*Savings/ }));
  const everyday = await screen.findByRole("menuitem", { name: "Everyday" });
  await act(async () => void fireEvent.click(everyday));
  await screen.findByRole("button", { name: "other side of 11" });
  await landsOn("none");
  expect(address()).toEqual({ account: "1" });
});

it("follows a link to another account while it is open", async () => {
  open("/transactions?account=1");
  await screen.findByRole("button", { name: "other side of 11" });
  await press("a link to Savings");
  await screen.findByRole("button", { name: "other side of 22" });
});
