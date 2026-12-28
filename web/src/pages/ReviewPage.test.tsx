import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import { getAISettings, getAIUnusual, type AIUnusual } from "../api/ai";
import {
  dismissAllDuplicatePairs,
  dismissDuplicatePair,
  getTransactionReview,
  type FinePair,
  type ReviewTxn,
} from "../api/client";
import { ConfirmContext } from "../components/confirmContext";
import { pairAnchor } from "../components/unusualData";
import { i18nReady } from "../i18n";
import { ReviewPage } from "./ReviewPage";

vi.mock(import("../api/ai"), async (original) => ({
  ...(await original()),
  getAISettings: vi.fn(),
  getAIUnusual: vi.fn(),
}));
vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  getTransactionReview: vi.fn(),
  dismissAllDuplicatePairs: vi.fn(() => Promise.resolve({ dismissed: 1 })),
  dismissDuplicatePair: vi.fn(() => Promise.resolve()),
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
  vi.clearAllMocks();
  vi.mocked(getAISettings).mockResolvedValue({ enabled: false } as never);
});

const txn = (id: number): ReviewTxn =>
  ({
    id,
    accountId: 1,
    date: "2026-03-02",
    amount: -1000,
    memo: "",
    info: "",
    paymentMode: 0,
    isSplit: false,
    status: 0,
  }) as ReviewTxn;

// The page's questions are answered yes.
const confirm = vi.fn<(o: { title?: unknown }) => Promise<boolean>>(() => Promise.resolve(true));

// Fine pair n is transactions 1000+2n and 1001+2n.
const finePairs = (n: number, reason: FinePair["reason"] = "reconciled"): FinePair[] =>
  Array.from({ length: n }, (_, i) => ({
    a: txn(1000 + 2 * i),
    b: txn(1001 + 2 * i),
    reason,
  }));

// Pair n is transactions 2n+1 and 2n+2.
function open(pairs: number, probablyFine: FinePair[] = [], at = "/review") {
  vi.mocked(getTransactionReview).mockResolvedValue({
    needsCategory: [],
    duplicates: Array.from({ length: pairs }, (_, n) => ({ a: txn(2 * n + 1), b: txn(2 * n + 2) })),
    probablyFine,
    unconfirmed: [],
    reversals: [],
    snoozed: [],
  });
  render(
    <MantineProvider>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ConfirmContext.Provider value={confirm}>
          <MemoryRouter initialEntries={[at]}>
            <ReviewPage />
          </MemoryRouter>
        </ConfirmContext.Provider>
      </QueryClientProvider>
    </MantineProvider>,
  );
}

const drawn = () => document.querySelectorAll('[id^="pair-"]').length;

it("draws 50 possible duplicates of a long list, and counts them all", async () => {
  open(1000);
  await screen.findByText("Possible duplicates (1000)");
  expect(drawn()).toBe(50);
  expect(screen.getByText("Show 50 more")).toBeTruthy();
});

it("draws the rest when asked, then offers no more", async () => {
  open(60);
  await screen.findByText("Possible duplicates (60)");
  expect(drawn()).toBe(50);
  fireEvent.click(screen.getByText("Show 10 more"));
  expect(drawn()).toBe(60);
  expect(screen.queryByText(/^Show \d+ more$/)).toBeNull();
});

it("draws the pair of a double charge the AI flagged, however far down it is", async () => {
  const on = {
    enabled: true,
    hasKey: true,
    baseUrl: "http://ai.test",
    model: "m",
    features: { unusual: true },
    walletsOff: [],
  };
  vi.mocked(getAISettings).mockResolvedValue(on as never);
  vi.mocked(getAIUnusual).mockResolvedValue({
    body: "",
    model: "m",
    feedback: 0,
    createdAt: "",
    rows: [
      {
        id: 1,
        transactionId: 120,
        otherId: 119,
        accountId: 1,
        date: "2026-03-02",
        otherDate: "2026-03-02",
        payee: "Shop",
        amount: 1000,
        currency: { symbol: "$", fracDigits: 2, decimalChar: ".", groupChar: "," },
        kind: "double",
        usual: 0,
        payments: 0,
      },
    ],
  } as unknown as AIUnusual);
  open(60);
  // The flags come after the list: the 50 first, then the flagged one with them.
  await waitFor(() => expect(document.getElementById(pairAnchor(119, 120))).not.toBeNull(), {
    timeout: 4000,
  });
  expect(drawn()).toBe(51);
  expect(screen.getByText("Show 9 more")).toBeTruthy();
});

it("folds the probably fine pairs under the others, each with its reason", async () => {
  open(1, [...finePairs(1), { a: txn(2000), b: txn(2001), reason: "schedule" }]);
  const fold = await screen.findByRole("button", { name: "Probably fine (2)" });
  expect(screen.getByText("Possible duplicates (1)")).toBeTruthy();
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  expect(drawn()).toBe(1);
  expect(screen.queryByText("Both reconciled")).toBeNull();
  fireEvent.click(fold);
  expect(drawn()).toBe(3);
  expect(screen.getByText("Both reconciled")).toBeTruthy();
  expect(screen.getByText("Same schedule")).toBeTruthy();
});

it("draws the probably fine pairs 50 at a time too", async () => {
  open(0, finePairs(60));
  fireEvent.click(await screen.findByRole("button", { name: "Probably fine (60)" }));
  expect(drawn()).toBe(50);
  fireEvent.click(screen.getByText("Show 10 more"));
  expect(drawn()).toBe(60);
});

it("says nothing is left when only probably fine pairs are, and keeps them in reach", async () => {
  open(0, finePairs(3));
  expect(await screen.findByText("Nothing left to review")).toBeTruthy();
  expect(screen.getByText("Possible duplicates (0)")).toBeTruthy();
  expect(screen.queryByText("No possible duplicates found.")).toBeNull();
  expect(screen.getByRole("button", { name: "Probably fine (3)" })).toBeTruthy();
});

it("has no group without such pairs", async () => {
  open(1);
  await screen.findByText("Possible duplicates (1)");
  expect(screen.queryByText(/^Probably fine/)).toBeNull();
});

it("marks all of the list, or all of the group, as not duplicates", async () => {
  open(2, finePairs(3));
  fireEvent.click(await screen.findByRole("button", { name: "Probably fine (3)" }));
  const [list, group] = screen.getAllByRole("button", { name: "Mark all as not duplicates" });
  fireEvent.click(list);
  await waitFor(() => expect(dismissAllDuplicatePairs).toHaveBeenLastCalledWith(1, false));
  expect(confirm.mock.lastCall?.[0].title).toBe("Mark all 2 pairs as not duplicates?");
  fireEvent.click(group);
  await waitFor(() => expect(dismissAllDuplicatePairs).toHaveBeenLastCalledWith(1, true));
  expect(confirm.mock.lastCall?.[0].title).toBe("Mark all 3 pairs as not duplicates?");
});

it("on one account, marks only that account's group", async () => {
  const other = { a: { ...txn(3000), accountId: 2 }, b: { ...txn(3001), accountId: 2 } };
  open(1, [...finePairs(1), { ...other, reason: "reconciled" }], "/review?account=1");
  fireEvent.click(await screen.findByRole("button", { name: "Probably fine (1)" }));
  fireEvent.click(screen.getAllByRole("button", { name: "Mark all as not duplicates" })[1]);
  await waitFor(() => expect(dismissDuplicatePair).toHaveBeenCalledTimes(1));
  expect(dismissDuplicatePair).toHaveBeenCalledWith(1, 1000, 1001);
  expect(dismissAllDuplicatePairs).not.toHaveBeenCalled();
});
