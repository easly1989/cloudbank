import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import { getAISettings } from "../api/ai";
import { getTransactionReview, mergeTransactions, type ReviewTxn } from "../api/client";
import { ConfirmContext } from "../components/confirmContext";
import { i18nReady } from "../i18n";
import { ReviewPage } from "./ReviewPage";

vi.mock(import("../api/ai"), async (original) => ({
  ...(await original()),
  getAISettings: vi.fn(),
}));
vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  getTransactionReview: vi.fn(),
  mergeTransactions: vi.fn(() => Promise.resolve(undefined as never)),
  listAccounts: vi.fn(() => Promise.resolve([])),
  listCategories: vi.fn(() => Promise.resolve([])),
  listPayees: vi.fn(() => Promise.resolve([])),
  listTemplates: vi.fn(() => Promise.resolve([])),
}));
vi.mock("../wallet/WalletProvider", () => ({
  useWallet: () => ({ currentWallet: { id: 1 } }),
}));
vi.mock("../dates", async (original) => ({
  ...(await original<typeof import("../dates")>()),
  useDateFormat: () => (d: string) => d,
}));
// The header reads the whole app's frame; the page's list does not depend on it.
vi.mock("../components/PageHeader", () => ({ PageHeader: () => null }));

beforeAll(async () => {
  await i18nReady;
});
beforeEach(() => {
  vi.mocked(getAISettings).mockResolvedValue({ enabled: false } as never);
  vi.mocked(mergeTransactions).mockClear();
});

const RECONCILED = 2;

const txn = (id: number, over: Partial<ReviewTxn> = {}): ReviewTxn => ({
  id,
  accountId: 1,
  date: "2026-03-02",
  amount: -4000,
  memo: "",
  info: "",
  paymentMode: 0,
  isSplit: false,
  status: 0,
  ...over,
});

// Opens the page on one pair; its buttons come back side a first.
async function open(a: ReviewTxn, b: ReviewTxn) {
  vi.mocked(getTransactionReview).mockResolvedValue({
    needsCategory: [],
    duplicates: [{ a, b }],
    unconfirmed: [],
    reversals: [],
    snoozed: [],
  });
  render(
    <MantineProvider>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ConfirmContext.Provider value={() => Promise.resolve(false)}>
          <MemoryRouter>
            <ReviewPage />
          </MemoryRouter>
        </ConfirmContext.Provider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  await screen.findByText("Possible duplicates (1)");
  const enabled = (name: string) =>
    screen.getAllByRole<HTMLButtonElement>("button", { name }).map((b) => !b.disabled);
  return { keep: enabled("Keep this"), edit: enabled("Edit"), remove: enabled("Delete") };
}

const NOTICE = /^This transaction is reconciled\. Changing a reconciled entry may result in/;

it("lets a reconciled transaction be kept, not changed or deleted", async () => {
  const can = await open(txn(1, { status: RECONCILED }), txn(2));
  expect(can).toEqual({ keep: [true, false], edit: [false, true], remove: [false, true] });
  expect(screen.getAllByText(NOTICE)).toHaveLength(1);

  fireEvent.click(screen.getAllByRole("button", { name: "Keep this" })[0]);
  await waitFor(() => expect(mergeTransactions).toHaveBeenCalledWith(1, 1, 2));
});

it("tells why the other side cannot be kept", async () => {
  await open(txn(1), txn(2, { status: RECONCILED }));
  const blocked = screen.getAllByRole("button", { name: "Keep this" })[0];
  const why = document.getElementById(blocked.getAttribute("aria-describedby") ?? "");
  expect(why?.textContent).toMatch(NOTICE);
});

it("protects a transfer whose other side is reconciled", async () => {
  const can = await open(txn(1), txn(2, { transferAccountId: 2, transferReconciled: true }));
  expect(can).toEqual({ keep: [false, true], edit: [true, false], remove: [true, false] });
  expect(screen.getByText(/^The other side of this transfer is reconciled\./)).toBeTruthy();
});

it("leaves only Not a duplicate when both are reconciled", async () => {
  const can = await open(txn(1, { status: RECONCILED }), txn(2, { status: RECONCILED }));
  expect(can).toEqual({ keep: [false, false], edit: [false, false], remove: [false, false] });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Not a duplicate" }).disabled).toBe(
    false,
  );
});

it("blocks nothing when neither is reconciled", async () => {
  const can = await open(txn(1, { status: 1 }), txn(2));
  expect(can).toEqual({ keep: [true, true], edit: [true, true], remove: [true, true] });
  expect(screen.queryByText(/reconciled/)).toBeNull();
});
