import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import {
  ApiError,
  bulkEditTransactions,
  checkIntegrity,
  fixIntegrity,
  listCategories,
  resolveIntegrity,
  type IntegrityIssue,
  type IntegrityRow as Row,
} from "../api/client";
import { type Ask, ConfirmContext } from "../components/confirmContext";
import i18n from "../i18n";
import { IntegrityRow, IssueRows } from "./IntegrityCard";

vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("../wallet/WalletProvider", () => ({ useWallet: () => ({ currentWallet: { id: 1 } }) }));
vi.mock("../api/client", async (original) => ({
  ...(await original<typeof import("../api/client")>()),
  checkIntegrity: vi.fn(),
  resolveIntegrity: vi.fn(),
  fixIntegrity: vi.fn(),
  bulkEditTransactions: vi.fn(),
  listCategories: vi.fn().mockResolvedValue([]),
  getDashboard: vi.fn().mockResolvedValue({ accounts: [] }),
}));

// What the card asks, and what the reader answers.
const confirm = vi.fn<Ask>();
beforeAll(() => i18n.changeLanguage("en"));
beforeEach(() => {
  confirm.mockReset().mockResolvedValue(false);
  vi.mocked(resolveIntegrity).mockReset();
});
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineProvider>
        <ConfirmContext.Provider value={confirm}>
          <MemoryRouter>
            <IntegrityRow />
          </MemoryRouter>
        </ConfirmContext.Provider>
      </MantineProvider>
    </QueryClientProvider>,
  );

const row = (id: number, payeeName: string): Row => ({
  id,
  accountId: 3,
  date: "2026-01-0" + id,
  amount: 1250,
  payeeName,
  categoryName: "Food",
  memo: "",
  isSplit: false,
});
const eur = { fracDigits: 2, decimalChar: ".", groupChar: ",", symbol: "€", symbolPrefix: true };

it("lists an issue's rows as register links and hands the picked ids to its actions", () => {
  const act = vi.fn();
  render(
    <MantineProvider>
      <MemoryRouter>
        <IssueRows
          rows={[row(1, "Shop"), row(2, "Bakery")]}
          total={5}
          accounts={new Map([[3, { name: "Checking", currency: eur }]])}
          actions={(ids) => (
            <button type="button" onClick={() => act(ids)}>
              Go
            </button>
          )}
        />
      </MemoryRouter>
    </MantineProvider>,
  );

  expect(screen.getByText("Shop").closest("a")).toHaveAttribute(
    "href",
    "/transactions?account=3&txn=1",
  );
  expect(screen.getAllByText(/Checking · Food/)).toHaveLength(2);
  expect(screen.getByText("The newest 2 of 5.")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Go" }));
  expect(act).toHaveBeenLastCalledWith([]);

  fireEvent.click(screen.getByLabelText("Select all"));
  fireEvent.click(screen.getByRole("button", { name: "Go" }));
  expect(act).toHaveBeenLastCalledWith([1, 2]);

  fireEvent.click(screen.getByLabelText(/^Select Shop, .*12.50/));
  fireEvent.click(screen.getByRole("button", { name: "Go" }));
  expect(act).toHaveBeenLastCalledWith([2]);
});

const sign = (rows: Row[], ignored: Row[]): { issues: IntegrityIssue[] } => ({
  issues: [
    {
      type: "category_sign",
      description: "",
      suggestion: "correct the sign",
      count: rows.length,
      ids: rows.map((r) => r.id),
      fixable: false,
      rows,
      ignoredCount: ignored.length,
      ignored,
    },
  ],
});

it("acts on the ticked rows, checks again, and keeps the error of an out-of-date list", async () => {
  const check = vi.mocked(checkIntegrity);
  const resolve = vi.mocked(resolveIntegrity);
  show();

  check.mockResolvedValueOnce(sign([row(1, "Shop"), row(2, "Bakery")], []));
  fireEvent.click(screen.getByRole("button", { name: "Run check" }));
  fireEvent.click(await screen.findByLabelText(/^Select Shop/));

  // Someone else fixed Shop: 409, and the check runs again under the message.
  resolve.mockRejectedValueOnce(new ApiError(409, "gone", "not_applicable"));
  check.mockResolvedValueOnce(sign([row(2, "Bakery")], []));
  fireEvent.click(screen.getByRole("button", { name: "Invert sign" }));
  await waitFor(() => expect(screen.queryByText("Shop")).toBeNull());
  expect(resolve).toHaveBeenLastCalledWith(1, "category_sign", "flip", [1], 0);
  expect(screen.getByRole("alert")).toBeInTheDocument();

  // The last row set aside: clean, no advice, and it can be brought back.
  resolve.mockResolvedValue({ changed: 1 });
  check.mockResolvedValue(sign([], [row(2, "Bakery")]));
  fireEvent.click(screen.getByLabelText(/^Select Bakery/));
  fireEvent.click(screen.getByRole("button", { name: "It's fine" }));
  expect(await screen.findByText("No issues found.")).toBeInTheDocument();
  expect(resolve).toHaveBeenLastCalledWith(1, "category_sign", "ignore", [2], 0);
  expect(screen.queryByText("correct the sign")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show set aside (1)" }));
  fireEvent.click(screen.getByLabelText(/^Select Bakery/));
  await waitFor(() => expect(screen.getByRole("button", { name: "Bring back" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Bring back" }));
  await waitFor(() =>
    expect(resolve).toHaveBeenLastCalledWith(1, "category_sign", "unignore", [2], 0),
  );
});

// The server refuses a change that touches more reconciled rows than it was told.
const refusing =
  <T,>(count: number, done: T) =>
  (...args: unknown[]) =>
    count > (args.at(-1) as number)
      ? Promise.reject(
          new ApiError(409, "no", "touches_reconciled", {
            count,
            accounts: [{ id: 3, name: "Checking", count }],
          }),
        )
      : Promise.resolve(done);

it("says how many reconciled transactions the fix changes, and a no changes none", async () => {
  vi.mocked(checkIntegrity).mockResolvedValue({
    issues: [
      {
        ...sign([row(1, "Shop"), row(2, "Bakery")], []).issues[0],
        type: "future_reconciled",
        fixable: true,
      },
    ],
  });
  vi.mocked(fixIntegrity).mockImplementation(refusing(2, { fixed: 2 }));
  show();
  fireEvent.click(screen.getByRole("button", { name: "Run check" }));
  const known = () => vi.mocked(fixIntegrity).mock.calls.map((c) => c[2]);
  fireEvent.click(await screen.findByRole("button", { name: "Fix" }));
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(confirm.mock.lastCall?.[0]).toMatchObject({
    body: "2 reconciled transactions will be marked cleared. Fix them?",
    careful: true,
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "Fix" })).toBeEnabled());
  expect(known()).toEqual([0]);
  // Not an error, and not a list out of date.
  expect(screen.queryByRole("alert")).toBeNull();
  confirm.mockResolvedValue(true);
  fireEvent.click(screen.getByRole("button", { name: "Fix" }));
  await waitFor(() => expect(known()).toEqual([0, 0, 2]));
  expect(confirm).toHaveBeenCalledTimes(2);
});

it("asks before it inverts or moves reconciled rows", async () => {
  vi.mocked(checkIntegrity).mockResolvedValue(sign([row(1, "Shop"), row(2, "Bakery")], []));
  vi.mocked(resolveIntegrity).mockImplementation(refusing(1, { changed: 2 }));
  vi.mocked(bulkEditTransactions).mockImplementation(refusing(1, { updated: 2 }));
  vi.mocked(listCategories).mockResolvedValue([{ id: 7, name: "Food", kind: "expense" }] as never);
  show();
  fireEvent.click(screen.getByRole("button", { name: "Run check" }));
  fireEvent.click(await screen.findByLabelText("Select all"));
  fireEvent.click(screen.getByRole("button", { name: "Invert sign" }));
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(confirm.mock.lastCall?.[0]).toMatchObject({
    body: "1 of the selected transactions is reconciled. Edit anyway?",
    careful: true,
  });
  expect(resolveIntegrity).toHaveBeenCalledTimes(1);

  confirm.mockResolvedValue(true);
  const to = screen.getByRole("combobox", { name: "Move to category" });
  await waitFor(() => expect(to).toBeEnabled());
  fireEvent.click(to);
  fireEvent.click(await screen.findByText("Food"));
  await waitFor(() =>
    expect(vi.mocked(bulkEditTransactions).mock.calls.map((c) => c[4])).toEqual([0, 1]),
  );
  expect(confirm).toHaveBeenCalledTimes(2);
});
