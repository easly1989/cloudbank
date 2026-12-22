import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, expect, it, vi } from "vitest";

import {
  ApiError,
  checkIntegrity,
  resolveIntegrity,
  type IntegrityIssue,
  type IntegrityRow as Row,
} from "../api/client";
import i18n from "../i18n";
import { IntegrityRow, IssueRows } from "./IntegrityCard";

vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("../wallet/WalletProvider", () => ({ useWallet: () => ({ currentWallet: { id: 1 } }) }));
vi.mock("../api/client", async (original) => ({
  ...(await original<typeof import("../api/client")>()),
  checkIntegrity: vi.fn(),
  resolveIntegrity: vi.fn(),
  listCategories: vi.fn().mockResolvedValue([]),
  getDashboard: vi.fn().mockResolvedValue({ accounts: [] }),
}));

beforeAll(() => i18n.changeLanguage("en"));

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
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineProvider>
        <MemoryRouter>
          <IntegrityRow />
        </MemoryRouter>
      </MantineProvider>
    </QueryClientProvider>,
  );

  check.mockResolvedValueOnce(sign([row(1, "Shop"), row(2, "Bakery")], []));
  fireEvent.click(screen.getByRole("button", { name: "Run check" }));
  fireEvent.click(await screen.findByLabelText(/^Select Shop/));

  // Someone else fixed Shop: 409, and the check runs again under the message.
  resolve.mockRejectedValueOnce(new ApiError(409, "gone", "not_applicable"));
  check.mockResolvedValueOnce(sign([row(2, "Bakery")], []));
  fireEvent.click(screen.getByRole("button", { name: "Invert sign" }));
  await waitFor(() => expect(screen.queryByText("Shop")).toBeNull());
  expect(resolve).toHaveBeenLastCalledWith(1, "category_sign", "flip", [1]);
  expect(screen.getByRole("alert")).toBeInTheDocument();

  // The last row set aside: clean, no advice, and it can be brought back.
  resolve.mockResolvedValue({ changed: 1 });
  check.mockResolvedValue(sign([], [row(2, "Bakery")]));
  fireEvent.click(screen.getByLabelText(/^Select Bakery/));
  fireEvent.click(screen.getByRole("button", { name: "It's fine" }));
  expect(await screen.findByText("No issues found.")).toBeInTheDocument();
  expect(resolve).toHaveBeenLastCalledWith(1, "category_sign", "ignore", [2]);
  expect(screen.queryByText("correct the sign")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show set aside (1)" }));
  fireEvent.click(screen.getByLabelText(/^Select Bakery/));
  await waitFor(() => expect(screen.getByRole("button", { name: "Bring back" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Bring back" }));
  await waitFor(() =>
    expect(resolve).toHaveBeenLastCalledWith(1, "category_sign", "unignore", [2]),
  );
});
