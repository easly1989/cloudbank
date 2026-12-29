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
  listVehicles: vi.fn(() => Promise.resolve([{ id: 8, name: "Family car", plate: "", notes: "" }])),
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
    info: "",
    paymentMode: 0,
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
    .mockImplementation((_w, _k, _d, _t, _o, known = 9) =>
      count > known
        ? Promise.reject(new ApiError(409, "no", "touches_reconciled", { count, accounts: [] }))
        : Promise.resolve({ token: "t" }),
    );
const known = () => vi.mocked(mergeRows).mock.calls.map((c) => c[5]);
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

it("locks what the only reconciled row keeps, and asks nothing when it stays whole", async () => {
  serve({ date: "2026-01-04", memo: "one" }, { status: 2, memo: "two" });
  serverCounts(0);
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
  expect(vi.mocked(mergeRows).mock.lastCall).toEqual([1, 1, 2, ["date", "memo", "status"], [], 0]);
  expect(confirm).not.toHaveBeenCalled();
});

it("asks before it changes the only reconciled row, and a no merges nothing", async () => {
  serve({ memo: "one" }, { status: 2, memo: "two" });
  serverCounts(1);
  const { confirm, onMerged } = open();
  fireEvent.click(await screen.findByRole("radio", { name: "1 · Memo: one" }));
  const merge = screen.getByRole("button", { name: "Merge" });
  fireEvent.click(merge);
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(confirm.mock.lastCall?.[0]).toMatchObject({
    body: "One of the two transactions is reconciled. Merge them anyway?",
    careful: true,
  });
  await waitFor(() => expect(merge).toBeEnabled());
  expect(onMerged).not.toHaveBeenCalled();
  fireEvent.click(merge);
  await waitFor(() => expect(onMerged).toHaveBeenCalledTimes(1));
  expect(vi.mocked(mergeRows).mock.lastCall?.slice(3)).toEqual([["status"], [], 1]);
});

it.each([
  ["reconciled_fields", /^One of the two was reconciled/],
  ["fields_differ", /^The two rows have changed/],
])("shows the rows as they are when they changed in the meantime: %s", async (code, words) => {
  const say = vi.spyOn(notifications, "show");
  serve({ memo: "one" }, { date: "2026-01-09" });
  vi.mocked(mergeRows)
    .mockReset()
    .mockRejectedValueOnce(new ApiError(409, "no", code))
    .mockResolvedValue({ token: "t" });
  const { onMerged } = open();
  const merge = await screen.findByRole("button", { name: "Merge" });
  expect(screen.getByRole("radiogroup", { name: "Date" })).toBeTruthy();
  serve({ memo: "one", info: "a" }, { date: "2026-01-09", info: "b", status: 2 });
  fireEvent.click(merge);
  await screen.findByRole("radiogroup", { name: "Info / check no." });
  expect(screen.queryByRole("radiogroup", { name: "Date" })).toBeNull();
  expect(say.mock.lastCall?.[0].message).toMatch(words);
  expect(onMerged).not.toHaveBeenCalled();
  fireEvent.click(merge);
  await waitFor(() => expect(onMerged).toHaveBeenCalledTimes(1));
  expect(vi.mocked(mergeRows).mock.lastCall?.slice(3, 5)).toEqual([["date", "status"], ["info"]]);
});

it("shows info, payment mode and vehicle only when they differ, and says which stay", async () => {
  serve(
    { importRef: "eb:1", info: "ref 1", paymentMode: 6, memo: "ENI" },
    { info: "", paymentMode: 4, vehicleId: 8, memo: "d=45210 v=38.2" },
  );
  serverCounts(0);
  open(1);
  // The bank's side is kept: what it has none of comes from the other, and the
  // memo comes with the vehicle whose figures it holds.
  expect(await screen.findByRole("radio", { name: "1 · Info / check no.: ref 1" })).toBeChecked();
  expect(screen.getByRole("radio", { name: "1 · Payment: Debit card" })).toBeChecked();
  expect(await screen.findByRole("radio", { name: "2 · Vehicle: Family car" })).toBeChecked();
  expect(screen.getByRole("radio", { name: "2 · Memo: d=45210 v=38.2" })).toBeChecked();
  expect(screen.getByText(/^The odometer and litres are in the memo/)).toBeTruthy();
  // They move together, whichever is pressed.
  fireEvent.click(screen.getByRole("radio", { name: "1 · Memo: ENI" }));
  expect(screen.getByRole("radio", { name: "1 · Vehicle: —" })).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Merge" }));
  await waitFor(() => expect(mergeRows).toHaveBeenCalledTimes(1));
  expect(vi.mocked(mergeRows).mock.lastCall?.slice(3, 5)).toEqual([
    [],
    ["vehicle", "info", "paymentMode"],
  ]);
});

it("leaves out info, payment mode and vehicle when the two rows say the same", async () => {
  serve({ info: "x", paymentMode: 6, vehicleId: 8 }, { info: "x", paymentMode: 6, vehicleId: 8 });
  open();
  await screen.findByRole("button", { name: "Merge" });
  for (const label of ["Info / check no.", "Payment", "Vehicle"])
    expect(screen.queryByText(label)).toBeNull();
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
