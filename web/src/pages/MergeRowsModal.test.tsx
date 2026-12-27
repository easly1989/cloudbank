import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, expect, it, vi } from "vitest";

import { ApiError, mergeRows } from "../api/client";
import { type Ask, ConfirmContext, ConfirmingContext } from "../components/confirmContext";
import i18n from "../i18n";
import { MergeRowsModal } from "./MergeRowsModal";
import type { MergeRow } from "./mergeRows";

vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("../api/client", async (original) => ({
  ...(await original<typeof import("../api/client")>()),
  mergeRows: vi.fn(),
  getTransaction: vi.fn((_w: number, id: number) => Promise.resolve(row(id))),
}));

beforeAll(() => i18n.changeLanguage("en"));

const row = (id: number) =>
  ({
    id,
    accountId: 3,
    date: "2026-01-05",
    amount: -1250,
    memo: "",
    status: 0,
    tags: [],
    createdAt: "2026-01-05T10:00:00Z",
  }) as unknown as MergeRow;
const eur = { fracDigits: 2, decimalChar: ".", groupChar: ",", symbol: "€", symbolPrefix: true };

it.each([
  [1, "One of the two transactions is reconciled. Merge them anyway?"],
  [2, "Both transactions are reconciled. Merge them anyway?"],
])("asks before it merges %i reconciled rows, and a no merges nothing", async (count, body) => {
  const confirm = vi.fn<Ask>().mockResolvedValueOnce(false).mockResolvedValue(true);
  const onMerged = vi.fn();
  vi.mocked(mergeRows)
    .mockReset()
    .mockImplementation((_w, _k, _d, _t, known = 9) =>
      count > known
        ? Promise.reject(new ApiError(409, "no", "touches_reconciled", { count, accounts: [] }))
        : Promise.resolve({ token: "t" }),
    );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineProvider>
        <ConfirmContext.Provider value={confirm}>
          <MergeRowsModal
            walletId={1}
            rows={[row(1), row(2)]}
            fmt={eur}
            accountName="Checking"
            onClose={() => {}}
            onMerged={onMerged}
          />
        </ConfirmContext.Provider>
      </MantineProvider>
    </QueryClientProvider>,
  );
  const known = () => vi.mocked(mergeRows).mock.calls.map((c) => c[4]);
  const merge = await screen.findByRole("button", { name: "Merge" });
  fireEvent.click(merge);
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(confirm.mock.lastCall?.[0]).toMatchObject({ body, careful: true });
  await waitFor(() => expect(merge).toBeEnabled());
  expect(known()).toEqual([0]);
  expect(onMerged).not.toHaveBeenCalled();
  fireEvent.click(merge);
  await waitFor(() => expect(onMerged).toHaveBeenCalledTimes(1));
  expect(known()).toEqual([0, 0, count]);
  expect(confirm).toHaveBeenCalledTimes(2);
});

it.each([false, true])("closes on Escape unless a question is asked: %s", async (asking) => {
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineProvider>
        <ConfirmContext.Provider value={vi.fn<Ask>()}>
          <ConfirmingContext.Provider value={asking}>
            <MergeRowsModal
              walletId={1}
              rows={[row(1), row(2)]}
              fmt={eur}
              accountName="Checking"
              onClose={onClose}
              onMerged={() => {}}
            />
          </ConfirmingContext.Provider>
        </ConfirmContext.Provider>
      </MantineProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole("button", { name: "Merge" });
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(asking ? 0 : 1);
});
