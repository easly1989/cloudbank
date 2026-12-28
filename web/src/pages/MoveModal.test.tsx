import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import { ApiError, moveTransaction, setTransactionStatus, type Account } from "../api/client";
import i18n from "../i18n";
import { MoveModal } from "./MoveModal";

type Row = {
  id: number;
  accountId: number;
  amount: number;
  status: number;
  date?: string;
  payeeId?: number;
  transferId?: number;
  other?: { accountId: number; status: number };
};
let ledger: Row[] = [];
const accounts = [
  { id: 1, name: "Everyday", currencyId: 1, closed: false },
  { id: 2, name: "Savings", currencyId: 1, closed: false },
  { id: 3, name: "Holiday", currencyId: 1, closed: false },
  { id: 4, name: "Old", currencyId: 1, closed: true },
  { id: 5, name: "Dollars", currencyId: 2, closed: false },
] as Account[];
const row = (r: Row) => ({
  date: "2026-01-05",
  memo: "",
  tags: [],
  isSplit: false,
  ...r,
  transferAccountId: r.other?.accountId ?? null,
});

vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ user: null }) }));
vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  getTransaction: vi.fn((_w: number, id: number) => {
    const r = ledger.find((x) => x.id === id);
    return r
      ? Promise.resolve(row(r) as never)
      : Promise.reject(new ApiError(404, "gone", "not_found"));
  }),
  countReconciled: vi.fn((_w: number, ids: number[]) => {
    const r = ledger.find((x) => x.id === ids[0]);
    const other = r?.other?.status === 2 ? r.other.accountId : null;
    return Promise.resolve({
      count: other ? 1 : 0,
      accounts: other ? [{ id: other, name: "", count: 1 }] : [],
    });
  }),
  getRegisterWindow: vi.fn((_w: number, account: number, _o: number, _l: number, q = "") => {
    const p = new URLSearchParams(q);
    const mine = ledger.filter((r) => r.accountId === account);
    const sum = (rows: Row[]) => rows.reduce((n, r) => n + r.amount, 0);
    const today = p.get("today")!;
    return Promise.resolve({
      rows: mine.filter((r) => r.status !== 2 && r.amount === Number(p.get("amountMin"))).map(row),
      summary: {
        today: sum(mine.filter((r) => (r.date ?? "2026-01-05") <= today)),
        future: sum(mine),
        reconciled: sum(mine.filter((r) => r.status === 2)),
      },
    } as never);
  }),
  moveTransaction: vi.fn((_w: number, id: number, accountId: number) => {
    ledger = ledger.map((r) => (r.id === id ? { ...r, accountId } : r));
    return Promise.resolve();
  }),
  setTransactionStatus: vi.fn(
    (_w: number, id: number, status: number, _known?: number, replacementId?: number) => {
      ledger = ledger.map((r) =>
        r.id === id ? { ...r, status } : r.id === replacementId ? { ...r, status: 2 } : r,
      );
      return Promise.resolve();
    },
  ),
}));

beforeAll(() => i18n.changeLanguage("en"));
beforeEach(() => {
  vi.mocked(moveTransaction).mockClear();
  vi.mocked(setTransactionStatus).mockClear();
});

const eur = { fracDigits: 2, decimalChar: ".", groupChar: ",", symbol: "€", symbolPrefix: true };
const onEnd = vi.fn();
const onChanged = vi.fn();
function open(ids: number[], list = accounts) {
  onEnd.mockClear();
  onChanged.mockClear();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MantineProvider env="test">
        <MoveModal
          walletId={1}
          ids={ids}
          accounts={list}
          payees={[{ id: 7, name: "Shop" }] as never}
          categories={[]}
          fmt={eur as never}
          onChanged={onChanged}
          onEnd={onEnd}
        />
      </MantineProvider>
    </QueryClientProvider>,
  );
}
const button = (name: string) => screen.findByRole("button", { name });
const choose = async (name: string) => {
  fireEvent.click(await screen.findByRole("combobox", { name: "Move to" }));
  fireEvent.click(await screen.findByRole("option", { name }));
};
const change = (label: string) => screen.findByTestId(`change-${label}`);

it("moves a row to the account picked, and shows both balances first", async () => {
  ledger = [
    { id: 10, accountId: 1, amount: -4500, status: 1, payeeId: 7 },
    { id: 11, accountId: 1, amount: 10000, status: 0 },
    { id: 20, accountId: 2, amount: 2000, status: 0 },
  ];
  open([10]);
  expect(await screen.findByText("Shop")).toBeInTheDocument();
  expect(await button("Move")).toBeDisabled();
  fireEvent.click(screen.getByRole("combobox", { name: "Move to" }));
  const offered = await screen.findAllByRole("option");
  expect(offered.map((o) => o.textContent)).toEqual(["Savings", "Holiday"]);
  fireEvent.click(offered[0]);
  await waitFor(async () =>
    expect(await change("Savings balance")).toHaveTextContent("€20.00→-€25.00"),
  );
  expect(await change("Everyday balance")).toHaveTextContent("€55.00→€100.00");
  fireEvent.click(await button("Move"));
  await waitFor(() => expect(onEnd).toHaveBeenCalledWith({ moved: 1, skipped: 0, to: [2] }));
  expect(moveTransaction).toHaveBeenCalledWith(1, 10, 2);
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it("a transaction dated later changes the future balance", async () => {
  ledger = [{ id: 10, accountId: 1, amount: -4500, status: 0, date: "2999-01-01" }];
  open([10]);
  await choose("Savings");
  expect(await change("Everyday future balance")).toHaveTextContent("-€45.00→€0.00");
  expect(screen.queryByTestId("change-Everyday balance")).toBeNull();
});

it("changes nothing when it is cancelled", async () => {
  ledger = [{ id: 10, accountId: 1, amount: -4500, status: 0 }];
  open([10]);
  await choose("Savings");
  fireEvent.click(await button("Cancel"));
  expect(onEnd).toHaveBeenCalledWith({ moved: 0, skipped: 1, to: [] });
  expect(moveTransaction).not.toHaveBeenCalled();
});

it("says so when there is no account to move to", async () => {
  ledger = [{ id: 10, accountId: 1, amount: -4500, status: 0 }];
  open([10], [accounts[0], accounts[3], accounts[4]]);
  expect(await screen.findByText(/no other open account/)).toBeInTheDocument();
  expect(await button("Move")).toBeDisabled();
});

it("moves one side of a transfer whose other side is reconciled", async () => {
  ledger = [
    {
      id: 10,
      accountId: 1,
      amount: 500,
      status: 0,
      transferId: 3,
      other: { accountId: 2, status: 2 },
    },
  ];
  open([10]);
  expect(await screen.findByText("Transfer from Savings")).toBeInTheDocument();
  expect(screen.getByText(/The other side, in Savings, stays reconciled/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("combobox", { name: "Move to" }));
  expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual(["Holiday"]);
});

it("takes a reconciled row out, with another in its place, and then moves it", async () => {
  ledger = [
    { id: 10, accountId: 1, amount: -4500, status: 2, payeeId: 7 },
    { id: 11, accountId: 1, amount: -4500, status: 1, payeeId: 7 },
    { id: 12, accountId: 1, amount: -100, status: 1 },
  ];
  open([10]);
  expect(await screen.findByText("This transaction is reconciled")).toBeInTheDocument();
  expect(screen.queryByRole("combobox", { name: "Move to" })).toBeNull();
  const out = await button("Take out of reconciled");
  expect(out).toBeDisabled();
  const choices = screen.getAllByRole("radio");
  expect(choices).toHaveLength(2);
  choices.forEach((c) => expect(c).not.toBeChecked());
  fireEvent.click(choices[1]);
  expect(await change("Everyday reconciled balance")).toHaveTextContent("-€45.00→€0.00");
  fireEvent.click(choices[0]);
  expect(await change("Everyday reconciled balance")).toHaveTextContent("-€45.00, no change");
  fireEvent.click(out);
  expect(await screen.findByText("Move transaction")).toBeInTheDocument();
  expect(setTransactionStatus).toHaveBeenCalledWith(1, 10, 0, 1, 11);
  expect(moveTransaction).not.toHaveBeenCalled();
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it("offers only to take it out when no other row fits", async () => {
  ledger = [{ id: 10, accountId: 1, amount: -4500, status: 2 }];
  open([10]);
  const only = await screen.findByRole("radio");
  fireEvent.click(only);
  fireEvent.click(await button("Take out of reconciled"));
  await waitFor(() => expect(setTransactionStatus).toHaveBeenCalledWith(1, 10, 0, 1, undefined));
});

it("moves several one at a time, keeping the account picked", async () => {
  ledger = [10, 11, 12, 13].map((id) => ({
    id,
    accountId: 1,
    amount: -100,
    status: id === 12 ? 2 : 0,
  }));
  open([10, 11, 12, 13]);
  expect(await screen.findByText("Move transaction (1 of 4)")).toBeInTheDocument();
  await choose("Savings");
  await waitFor(async () =>
    expect(await change("Everyday balance")).toHaveTextContent("-€4.00→-€3.00"),
  );
  fireEvent.click(await button("Move"));
  expect(await screen.findByText("Move transaction (2 of 4)")).toBeInTheDocument();
  // The balances already have the first move in them.
  await waitFor(async () =>
    expect(await change("Everyday balance")).toHaveTextContent("-€3.00→-€2.00"),
  );
  expect(await change("Savings balance")).toHaveTextContent("-€1.00→-€2.00");
  fireEvent.click(await button("Skip"));
  // The reconciled one, at its turn: none of the rows being moved stands in for it.
  expect(await screen.findByText("This transaction is reconciled (3 of 4)")).toBeInTheDocument();
  expect(await screen.findAllByRole("radio")).toHaveLength(1);
  fireEvent.click(await button("Skip"));
  expect(await screen.findByText("Move transaction (4 of 4)")).toBeInTheDocument();
  fireEvent.click(await button("Stop here"));
  expect(onEnd).toHaveBeenCalledWith({ moved: 1, skipped: 3, to: [2] });
  expect(vi.mocked(moveTransaction).mock.calls.map((c) => c[1])).toEqual([10]);
});

it("shows a row reconciled meanwhile as it is now", async () => {
  ledger = [{ id: 10, accountId: 1, amount: -100, status: 0 }];
  open([10]);
  await choose("Savings");
  vi.mocked(moveTransaction).mockImplementationOnce(() => {
    ledger = [{ ...ledger[0], status: 2 }];
    return Promise.reject(new ApiError(409, "no", "reconciled"));
  });
  fireEvent.click(await button("Move"));
  expect(await screen.findByText("This transaction is reconciled")).toBeInTheDocument();
  expect(onEnd).not.toHaveBeenCalled();
});

it("goes past a row that is gone", async () => {
  ledger = [{ id: 11, accountId: 1, amount: -100, status: 0 }];
  open([10, 11]);
  const dialog = await screen.findByRole("dialog");
  expect(
    await within(dialog).findByText("The transaction could not be loaded."),
  ).toBeInTheDocument();
  fireEvent.click(await button("Skip"));
  expect(await screen.findByText("Move transaction (2 of 2)")).toBeInTheDocument();
});
