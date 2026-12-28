import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { notifications } from "@mantine/notifications";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import { ApiError, getTransaction, mergeRows } from "../api/client";
import { type Ask, ConfirmContext, ConfirmingContext } from "../components/confirmContext";
import i18n from "../i18n";
import { MergeRowsModal } from "./MergeRowsModal";
import type { MergeRow } from "./mergeRows";

vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("../api/client", async (original) => ({
  ...(await original<typeof import("../api/client")>()),
  mergeRows: vi.fn(),
  getTransaction: vi.fn(),
}));

beforeAll(() => i18n.changeLanguage("en"));
beforeEach(() => serve());

const row = (id: number, over: Partial<MergeRow> = {}) =>
  ({
    id,
    accountId: 3,
    date: "2026-01-05",
    amount: -1250,
    memo: "",
    status: 0,
    tags: [],
    createdAt: "2026-01-05T10:00:00Z",
    ...over,
  }) as unknown as MergeRow;
/** What the server answers for each row: plain, but for these. */
const serve = (...over: Partial<MergeRow>[]) =>
  vi.mocked(getTransaction).mockImplementation((_w, id) => Promise.resolve(row(id, over[id - 1])));
const eur = { fracDigits: 2, decimalChar: ".", groupChar: ",", symbol: "€", symbolPrefix: true };

/** A server where `count` reconciled rows would change. */
const serverCounts = (count: number) =>
  vi
    .mocked(mergeRows)
    .mockReset()
    .mockImplementation((_w, _k, _d, _t, known = 9) =>
      count > known
        ? Promise.reject(new ApiError(409, "no", "touches_reconciled", { count, accounts: [] }))
        : Promise.resolve({ token: "t" }),
    );
const known = () => vi.mocked(mergeRows).mock.calls.map((c) => c[4]);
const open = (keepId?: number) => {
  const confirm = vi.fn<Ask>().mockResolvedValueOnce(false).mockResolvedValue(true);
  const onMerged = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineProvider>
        <ConfirmContext.Provider value={confirm}>
          <MergeRowsModal
            walletId={1}
            rows={[row(1), row(2)]}
            keepId={keepId}
            fmt={eur}
            accountName="Checking"
            onClose={() => {}}
            onMerged={onMerged}
          />
        </ConfirmContext.Provider>
      </MantineProvider>
    </QueryClientProvider>,
  );
  return { confirm, onMerged };
};

it("asks before it merges two reconciled rows, and a no merges nothing", async () => {
  serverCounts(2);
  const { confirm, onMerged } = open();
  const merge = await screen.findByRole("button", { name: "Merge" });
  fireEvent.click(merge);
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(confirm.mock.lastCall?.[0]).toMatchObject({
    body: "Both transactions are reconciled. Merge them anyway?",
    careful: true,
  });
  await waitFor(() => expect(merge).toBeEnabled());
  expect(known()).toEqual([0]);
  expect(onMerged).not.toHaveBeenCalled();
  fireEvent.click(merge);
  await waitFor(() => expect(onMerged).toHaveBeenCalledTimes(1));
  expect(known()).toEqual([0, 0, 2]);
  expect(confirm).toHaveBeenCalledTimes(2);
});

it("locks what the only reconciled row keeps, and asks nothing", async () => {
  serve({ date: "2026-01-04", memo: "one" }, { status: 2, memo: "two" });
  serverCounts(1);
  const { confirm, onMerged } = open();
  const merge = await screen.findByRole("button", { name: "Merge" });
  // The memo is a choice, the date is not; the amount is the same in both.
  expect(screen.getAllByRole("radiogroup").map((g) => g.getAttribute("aria-label"))).toEqual([
    "Memo",
  ]);
  expect(screen.getByText("· because that row is reconciled")).toBeTruthy();
  expect(screen.getByText("· because one of the two is")).toBeTruthy();
  fireEvent.click(merge);
  await waitFor(() => expect(onMerged).toHaveBeenCalledTimes(1));
  expect(vi.mocked(mergeRows).mock.lastCall).toEqual([1, 1, 2, ["date", "memo", "status"], 1]);
  expect(confirm).not.toHaveBeenCalled();
});

it.each([
  ["touches_reconciled", { count: 1, accounts: [] }],
  ["reconciled_fields", undefined],
])("shows the lock when a row was reconciled in the meantime: %s", async (code, found) => {
  const say = vi.spyOn(notifications, "show");
  serve({ memo: "one" }, { date: "2026-01-09" });
  vi.mocked(mergeRows)
    .mockReset()
    .mockRejectedValueOnce(new ApiError(409, "no", code, found))
    .mockResolvedValue({ token: "t" });
  const { confirm, onMerged } = open();
  const merge = await screen.findByRole("button", { name: "Merge" });
  expect(screen.getByRole("radiogroup", { name: "Date" })).toBeTruthy();
  serve({ memo: "one" }, { date: "2026-01-09", status: 2 });
  fireEvent.click(merge);
  await waitFor(() => expect(screen.queryByRole("radiogroup", { name: "Date" })).toBeNull());
  expect(say.mock.lastCall?.[0].message).toMatch(/^One of the two was reconciled/);
  expect(confirm).not.toHaveBeenCalled();
  expect(onMerged).not.toHaveBeenCalled();
  fireEvent.click(merge);
  await waitFor(() => expect(onMerged).toHaveBeenCalledTimes(1));
  expect(vi.mocked(mergeRows).mock.lastCall?.slice(3)).toEqual([["date", "status"], 1]);
});

it("starts from the row to keep, whichever stays (#999)", async () => {
  serve({ importRef: "eb:1", memo: "bank" }, { date: "2026-01-09", memo: "" });
  serverCounts(0);
  open(2);
  const merge = await screen.findByRole("button", { name: "Merge" });
  // The bank's row is the one that stays; the empty memo comes from it.
  fireEvent.click(merge);
  await waitFor(() => expect(mergeRows).toHaveBeenCalledTimes(1));
  expect(vi.mocked(mergeRows).mock.lastCall?.slice(1, 4)).toEqual([1, 2, ["date"]]);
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
