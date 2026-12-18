import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, expect, it, vi } from "vitest";

import type { IntegrityRow } from "../api/client";
import i18n from "../i18n";
import { IssueRows } from "./IntegrityCard";

vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ user: null }) }));

beforeAll(() => i18n.changeLanguage("en"));

const row = (id: number, payeeName: string): IntegrityRow => ({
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

  fireEvent.click(screen.getByRole("button", { name: "Go" }));
  expect(act).toHaveBeenLastCalledWith([]);

  fireEvent.click(screen.getByLabelText("Select all"));
  fireEvent.click(screen.getByRole("button", { name: "Go" }));
  expect(act).toHaveBeenLastCalledWith([1, 2]);

  fireEvent.click(screen.getByLabelText("Select Shop"));
  fireEvent.click(screen.getByRole("button", { name: "Go" }));
  expect(act).toHaveBeenLastCalledWith([2]);
});
