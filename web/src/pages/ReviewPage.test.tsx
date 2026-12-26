import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import { getAISettings, getAIUnusual, type AIUnusual } from "../api/ai";
import { getTransactionReview, type ReviewTxn } from "../api/client";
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

// Pair n is transactions 2n+1 and 2n+2.
function open(pairs: number) {
  vi.mocked(getTransactionReview).mockResolvedValue({
    needsCategory: [],
    duplicates: Array.from({ length: pairs }, (_, n) => ({ a: txn(2 * n + 1), b: txn(2 * n + 2) })),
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
