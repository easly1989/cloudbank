import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import { ApiError, moveTransaction, type Account } from "../api/client";
import { ConfirmProvider } from "../components/confirm";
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
  fromFile?: boolean;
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
  moveTransaction: vi.fn(
    (_w: number, id: number, accountId: number, _known?: number, replacementId?: number) => {
      ledger = ledger.map((r) =>
        r.id === id
          ? { ...r, accountId, status: r.status === 2 ? 1 : r.status }
          : r.id === replacementId
            ? { ...r, status: 2 }
            : r,
      );
      return Promise.resolve();
    },
  ),
}));

beforeAll(() => i18n.changeLanguage("en"));
beforeEach(() => {
  vi.mocked(moveTransaction).mockClear();
});

const eur = { fracDigits: 2, decimalChar: ".", groupChar: ",", symbol: "€", symbolPrefix: true };
const onEnd = vi.fn();
const onChanged = vi.fn();
function open(id: number, list = accounts) {
  onEnd.mockClear();
  onChanged.mockClear();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MantineProvider env="test">
        <ConfirmProvider>
          <MoveModal
            walletId={1}
            id={id}
            accounts={list}
            payees={[{ id: 7, name: "Shop" }] as never}
            categories={[]}
            fmt={eur as never}
            onChanged={onChanged}
            onEnd={onEnd}
          />
        </ConfirmProvider>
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
  open(10);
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
  await waitFor(() => expect(onEnd).toHaveBeenCalledWith(2));
  expect(moveTransaction).toHaveBeenCalledWith(1, 10, 2, 0, undefined);
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it("a transaction dated later changes the future balance", async () => {
  ledger = [{ id: 10, accountId: 1, amount: -4500, status: 0, date: "2999-01-01" }];
  open(10);
  await choose("Savings");
  expect(await change("Everyday future balance")).toHaveTextContent("-€45.00→€0.00");
  expect(screen.queryByTestId("change-Everyday balance")).toBeNull();
});

it("changes nothing when it is cancelled", async () => {
  ledger = [{ id: 10, accountId: 1, amount: -4500, status: 0 }];
  open(10);
  await choose("Savings");
  fireEvent.click(await button("Cancel"));
  expect(onEnd).toHaveBeenCalledWith(null);
  expect(moveTransaction).not.toHaveBeenCalled();
});

it("says so when there is no account to move to", async () => {
  ledger = [{ id: 10, accountId: 1, amount: -4500, status: 0 }];
  open(10, [accounts[0], accounts[3], accounts[4]]);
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
  open(10);
  expect(await screen.findByText("Transfer from Savings")).toBeInTheDocument();
  expect(screen.getByText(/The other side, in Savings, stays reconciled/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("combobox", { name: "Move to" }));
  expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual(["Holiday"]);
});

it("moves a reconciled row with another in its place, all in one go", async () => {
  ledger = [
    { id: 10, accountId: 1, amount: -4500, status: 2, payeeId: 7 },
    { id: 11, accountId: 1, amount: -4500, status: 1, payeeId: 7 },
    { id: 12, accountId: 1, amount: -100, status: 1 },
  ];
  open(10);
  expect(await screen.findByText(/It arrives in the new account as Cleared/)).toBeInTheDocument();
  const choices = screen.getAllByRole("radio");
  expect(choices).toHaveLength(2);
  choices.forEach((c) => expect(c).not.toBeChecked());
  await choose("Savings");
  expect(await button("Move")).toBeDisabled(); // nothing chosen yet
  fireEvent.click(choices[1]);
  expect(await change("Everyday reconciled balance")).toHaveTextContent("-€45.00→€0.00");
  fireEvent.click(choices[0]);
  expect(await change("Everyday reconciled balance")).toHaveTextContent("-€45.00, no change");
  expect(moveTransaction).not.toHaveBeenCalled();
  fireEvent.click(await button("Move"));
  await waitFor(() => expect(onEnd).toHaveBeenCalledWith(2));
  expect(moveTransaction).toHaveBeenCalledExactlyOnceWith(1, 10, 2, 1, 11);
  expect(screen.queryByText(/Break the reconciled balance/)).toBeNull();
});

it("asks once more when nothing takes the place of a reconciled row", async () => {
  ledger = [
    { id: 10, accountId: 1, amount: -4500, status: 2, payeeId: 7 },
    { id: 11, accountId: 1, amount: -4500, status: 1, payeeId: 7 },
  ];
  open(10);
  await choose("Savings");
  fireEvent.click(await screen.findByRole("radio", { name: "No, only adjust this one" }));
  fireEvent.click(await button("Move"));
  const title = "Break the reconciled balance of Everyday?";
  const asked = await screen.findByRole("dialog", { name: title });
  expect(asked).toHaveTextContent("will no longer match its statement");
  expect(asked).toHaveTextContent("Everyday reconciled balance: -€45.00 → €0.00");
  fireEvent.click(within(asked).getByRole("button", { name: "Go back" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: title })).toBeNull());
  expect(moveTransaction).not.toHaveBeenCalled();
  expect(onEnd).not.toHaveBeenCalled();
  // What was chosen is still there.
  expect(screen.getByRole("radio", { name: "No, only adjust this one" })).toBeChecked();
  fireEvent.click(await button("Move"));
  fireEvent.click(await button("Move anyway"));
  await waitFor(() => expect(onEnd).toHaveBeenCalledWith(2));
  expect(moveTransaction).toHaveBeenCalledExactlyOnceWith(1, 10, 2, 1, undefined);
});

it("asks too when no other row could take its place", async () => {
  ledger = [{ id: 10, accountId: 1, amount: -4500, status: 2 }];
  open(10);
  expect(await screen.findByText(/has no other transaction for this amount/)).toBeInTheDocument();
  expect(screen.queryByRole("radio")).toBeNull();
  await choose("Savings");
  fireEvent.click(await button("Move"));
  fireEvent.click(await button("Move anyway"));
  await waitFor(() => expect(moveTransaction).toHaveBeenCalledWith(1, 10, 2, 1, undefined));
});

it("does not ask when the reconciled balance stays the same without it", async () => {
  ledger = [{ id: 10, accountId: 1, amount: 0, status: 2 }];
  open(10);
  await choose("Savings");
  fireEvent.click(await button("Move"));
  await waitFor(() => expect(onEnd).toHaveBeenCalledWith(2));
});

it("shows a row reconciled meanwhile as it is now", async () => {
  ledger = [{ id: 10, accountId: 1, amount: -100, status: 0 }];
  open(10);
  await choose("Savings");
  vi.mocked(moveTransaction).mockImplementationOnce(() => {
    ledger = [{ ...ledger[0], status: 2 }];
    return Promise.reject(new ApiError(409, "no", "touches_reconciled"));
  });
  fireEvent.click(await button("Move"));
  expect(await screen.findByText(/This transaction is reconciled/)).toBeInTheDocument();
  expect(onEnd).not.toHaveBeenCalled();
});

it("says so when the row is gone", async () => {
  ledger = [];
  open(10);
  const dialog = await screen.findByRole("dialog");
  expect(
    await within(dialog).findByText("The transaction could not be loaded."),
  ).toBeInTheDocument();
  expect(await button("Move")).toBeDisabled();
});

it("warns about importing the file again, only for a row that a file may have brought", async () => {
  const note = /importing that file into Everyday again would add it again/;
  ledger = [
    { id: 10, accountId: 1, amount: -100, status: 0, fromFile: true },
    { id: 11, accountId: 1, amount: -100, status: 0 },
  ];
  open(10);
  expect(await screen.findByText(note)).toBeInTheDocument();
  cleanup();
  open(11);
  expect(await screen.findByRole("combobox", { name: "Move to" })).toBeInTheDocument();
  expect(screen.queryByText(note)).toBeNull();
});
