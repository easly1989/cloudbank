import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import {
  bulkEditTransactions,
  getRegisterSelection,
  getRegisterWindow,
  setTransactionStatus,
  type RegisterRow,
} from "../api/client";
import { ConfirmContext } from "../components/confirmContext";
import { i18nReady } from "../i18n";
import { TransactionsPage } from "./TransactionsPage";

// An account of the server's: what it answers follows the request's own filters.
let ledger: { id: number; amount: number; status: number }[] = [];
// How many of the next reads of the rows to keep fail.
let failing = 0;
const kept = (query: string) => {
  const p = new URLSearchParams(query);
  const keep = (p.get("keep") ?? "").split(",").map(Number);
  return ledger.filter(
    (r) =>
      keep.includes(r.id) ||
      ((p.get("hideReconciled") !== "true" || r.status !== 2) &&
        (!p.has("status") || r.status === Number(p.get("status")))),
  );
};

vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  listAccounts: vi.fn(() =>
    Promise.resolve(
      ["Everyday", "Savings"].map((name, i) => ({
        id: i + 1,
        name,
        initialBalance: 0,
        closed: false,
        currencyFracDigits: 2,
        currencyDecimalChar: ".",
        currencyGroupChar: ",",
        currencySymbol: "$",
        currencySymbolPrefix: true,
      })) as never,
    ),
  ),
  getRegisterWindow: vi.fn((_w: number, _a: number, offset: number, limit: number, q = "") => {
    const rows = kept(q);
    const reconciled = ledger.reduce((s, r) => (r.status === 2 ? s + r.amount : s), 0);
    return Promise.resolve({
      rows: rows.slice(offset, offset + limit).map((r) => ({ ...r, accountId: 1, tags: [] })),
      total: rows.length,
      offset,
      hiddenNewer: 0,
      reconciledMarks: [],
      summary: { bank: 0, today: 0, future: 0, reconciled },
    } as never);
  }),
  getRegisterSelection: vi.fn((_w: number, _a: number, q = "") => {
    if (q.includes("keep=") && failing > 0) {
      failing--;
      return Promise.reject(new Error("no"));
    }
    const rows = kept(q);
    return Promise.resolve({
      ids: rows.map((r) => r.id),
      amounts: rows.map((r) => r.amount),
      statuses: rows.map((r) => r.status),
      transfers: {},
      splits: [],
    });
  }),
  setTransactionStatus: vi.fn((_w: number, id: number, status: number) => {
    ledger = ledger.map((r) => (r.id === id ? { ...r, status } : r));
    return Promise.resolve({} as never);
  }),
  bulkEditTransactions: vi.fn(),
  getTransactionReview: vi.fn(() => Promise.resolve({} as never)),
  listGoals: vi.fn(() => Promise.resolve([])),
  listCurrencies: vi.fn(() => Promise.resolve([])),
  listCategories: vi.fn(() => Promise.resolve([])),
  listPayees: vi.fn(() => Promise.resolve([])),
  listTags: vi.fn(() => Promise.resolve([])),
  listTemplates: vi.fn(() => Promise.resolve([])),
}));
vi.mock("../wallet/WalletProvider", () => ({
  useWallet: () => ({ currentWallet: { id: 1 } }),
}));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ user: { preferences: {} } }) }));
vi.mock("./useBankLine", () => ({ useBankLine: () => ({}) }));
vi.mock("./RegisterBankRow", () => ({ RegisterBankRow: () => null }));
vi.mock("./goals/RegisterGoalsFigure", () => ({ RegisterGoalsFigure: () => null }));
vi.mock("../components/PageHeader", () => ({
  // Reconcile is in a menu on a desktop, and in this list on a phone.
  PageHeader: (p: {
    title: ReactNode;
    bar: { more: ({ label: string; onClick?: () => void } | false)[] };
  }) => (
    <>
      {p.title}
      {p.bar.more.map(
        (m) =>
          m && (
            <button key={m.label} onClick={m.onClick}>
              {m.label}
            </button>
          ),
      )}
    </>
  ),
}));
// The ledger measures itself to draw its rows, which jsdom cannot: plain rows
// instead, with the tick and the status change the page is given.
vi.mock("./RegisterTable", () => ({
  RegisterTable: (p: {
    rows: RegisterRow[];
    selected: Set<number>;
    onToggleSelect: (id: number) => void;
    onToggleAll: (ids: number[], on: boolean) => void;
    onToggleStatus: (r: RegisterRow, status: number) => void;
    empty?: ReactNode;
    notice?: ReactNode;
  }) => (
    <div>
      {p.notice}
      {p.empty}
      <button
        onClick={() =>
          p.onToggleAll(
            p.rows.map((r) => r.id),
            true,
          )
        }
      >
        All
      </button>
      {p.rows.map((r) => (
        <div key={r.id} data-testid="row">
          <input
            type="checkbox"
            aria-label={`tick ${r.id}`}
            checked={p.selected.has(r.id)}
            onChange={() => p.onToggleSelect(r.id)}
          />
          <button onClick={() => p.onToggleStatus(r, 2)}>{`R ${r.id}`}</button>
        </div>
      ))}
    </div>
  ),
}));

beforeAll(async () => {
  await i18nReady;
});
beforeEach(() => {
  localStorage.clear();
  vi.mocked(getRegisterWindow).mockClear();
  failing = 0;
  ledger = [
    { id: 1, amount: -1000, status: 2 },
    { id: 2, amount: -2000, status: 1 },
    { id: 3, amount: -300, status: 0 },
    { id: 4, amount: -4000, status: 2 },
  ];
});

let client: QueryClient;
async function open(address = "/transactions") {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider>
      <QueryClientProvider client={client}>
        <ConfirmContext.Provider value={() => Promise.resolve(false)}>
          <MemoryRouter initialEntries={[address]}>
            <TransactionsPage />
          </MemoryRouter>
        </ConfirmContext.Provider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  // The first answer is in, so the account is there to reconcile.
  await waitFor(() => expect(vi.mocked(getRegisterWindow)).toHaveBeenCalled());
  await act(async () => {});
}
const start = () => fireEvent.click(screen.getByRole("button", { name: "Reconcile" }));
const shown = () => screen.queryAllByRole("checkbox", { name: /^tick/ }).map((c) => c.ariaLabel);
const labels = (...ids: number[]) => ids.map((id) => `tick ${id}`);
const cleared = () => screen.getByText("Cleared balance").parentElement?.textContent;

it("shows only what is not reconciled, and everything again after Cancel", async () => {
  await open();
  await waitFor(() => expect(shown()).toEqual(labels(1, 2, 3, 4)));
  start();
  await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
  // The reconciled ones still count, though they are not on screen.
  expect(cleared()).toContain("50.00");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(shown()).toEqual(labels(1, 2, 3, 4)));
});

it("keeps the reader's own filters, and adds to them", async () => {
  await open("/transactions?st=1");
  await waitFor(() => expect(shown()).toEqual(labels(2)));
  start();
  await waitFor(() => {
    const q = new URLSearchParams(vi.mocked(getRegisterWindow).mock.lastCall?.[4]);
    expect([q.get("status"), q.get("hideReconciled")]).toEqual(["1", "true"]);
  });
  // It is not a filter of the reader's: nothing of it is saved.
  expect(JSON.stringify({ ...localStorage })).not.toContain("econciled");
});

it("asks for nothing else first when opened from the accounts page", async () => {
  await open("/transactions?reconcile=1");
  await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
  for (const call of vi.mocked(getRegisterWindow).mock.calls)
    expect(call[4]).toContain("hideReconciled=true");
});

const tick = (id: number) => fireEvent.click(screen.getByRole("checkbox", { name: `tick ${id}` }));
const ticked = () =>
  screen.queryAllByRole("checkbox", { name: /^tick/, checked: true }).map((c) => c.ariaLabel);
const mark = (id: number) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name: `R ${id}` })));
const press = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));

it("keeps a row marked reconciled on screen until the end, and counts it once", async () => {
  await open();
  start();
  await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
  tick(2);
  expect(cleared()).toContain("70.00");
  await mark(2);
  expect(setTransactionStatus).toHaveBeenCalledWith(1, 2, 2);
  // Read again with the row kept, though its status is hidden now.
  await waitFor(() =>
    expect(vi.mocked(getRegisterWindow).mock.lastCall?.[4]).toMatch(/hideReconciled=true.*keep=2/),
  );
  await act(async () => {});
  expect(shown()).toEqual(labels(2, 3));
  expect(cleared()).toContain("70.00");
  // Nothing left to mark: it is reconciled already.
  expect(screen.getByRole("button", { name: "Finish (0)" })).toBeDisabled();
  await press("Cancel");
  await waitFor(() => expect(shown()).toEqual(labels(1, 2, 3, 4)));
  // The next reconcile starts from what is open then.
  start();
  await waitFor(() => expect(shown()).toEqual(labels(3)));
});

it("keeps a row the reader's own status filter would hide once marked", async () => {
  await open("/transactions?st=1");
  start();
  await waitFor(() => expect(shown()).toEqual(labels(2)));
  await mark(2);
  await waitFor(() => expect(vi.mocked(getRegisterWindow).mock.lastCall?.[4]).toContain("keep=2"));
  await act(async () => {});
  expect(shown()).toEqual(labels(2));
});

it("keeps and counts once a ticked row marked somewhere else, as by the bank sync", async () => {
  await open();
  start();
  await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
  tick(2);
  ledger = ledger.map((r) => (r.id === 2 ? { ...r, status: 2 } : r));
  await act(() => client.invalidateQueries({ queryKey: ["register"] }));
  await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
  await waitFor(() => expect(cleared()).toContain("70.00"));
});

it.each(["at the next refresh", "by itself"])(
  "checks the ticks again %s after a check failed, and Finish waits for it",
  async (when) => {
    await open();
    start();
    await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
    tick(2);
    tick(3);
    await waitFor(() => expect(screen.getByRole("button", { name: "Finish (2)" })).toBeEnabled());
    ledger = ledger.map((r) => (r.id === 2 ? { ...r, status: 2 } : r));
    failing = 1;
    vi.useFakeTimers();
    try {
      await act(async () => {
        void client.invalidateQueries({ queryKey: ["register"] });
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(failing).toBe(0);
      expect.soft(screen.getByRole("button", { name: /^Finish/ })).toBeDisabled();
      await act(async () => {
        // The same answer as before: nothing on the page has changed since.
        if (when === "at the next refresh")
          void client.invalidateQueries({ queryKey: ["register"] });
        await vi.advanceTimersByTimeAsync(when === "by itself" ? 6000 : 100);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(cleared()).toContain("73.00");
    expect(screen.getByRole("button", { name: "Finish (1)" })).toBeEnabled();
  },
);

it("counts once a row reconciled before the first check and ticked after it", async () => {
  await open();
  // The page has it open; by the time what is open is read, it is not.
  const read = vi.mocked(getRegisterSelection).getMockImplementation()!;
  vi.mocked(getRegisterSelection).mockImplementationOnce((...args) => {
    ledger = ledger.map((r) => (r.id === 2 ? { ...r, status: 2 } : r));
    return read(...args);
  });
  start();
  await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
  await waitFor(() => expect(ledger[1].status).toBe(2));
  tick(2);
  await act(() => client.invalidateQueries({ queryKey: ["register"] }));
  // It is kept on screen as any other, once the check has found it.
  await waitFor(() => expect(vi.mocked(getRegisterWindow).mock.lastCall?.[4]).toContain("keep=2"));
  await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
  expect(cleared()).toContain("70.00");
  expect(screen.getByRole("button", { name: "Finish (0)" })).toBeDisabled();
});

it("drops the tick of a row deleted somewhere else", async () => {
  await open();
  start();
  await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
  tick(2);
  tick(3);
  ledger = ledger.filter((r) => r.id !== 2);
  await act(() => client.invalidateQueries({ queryKey: ["register"] }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Finish (1)" })).toBeTruthy());
  expect(shown()).toEqual(labels(3));
});

it("shows everything again only once Finish has marked the rows", async () => {
  let done = () => {};
  vi.mocked(bulkEditTransactions).mockImplementationOnce(
    (_w, ids) =>
      new Promise((resolve) => {
        done = () => {
          ledger = ledger.map((r) => (ids.includes(r.id) ? { ...r, status: 2 } : r));
          resolve({ updated: ids.length });
        };
      }),
  );
  await open();
  start();
  await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
  tick(2);
  await press("Finish (1)");
  expect(bulkEditTransactions).toHaveBeenLastCalledWith(1, [2], "status", 2);
  expect(shown()).toEqual(labels(2, 3));
  await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled());
  expect(shown()).toEqual(labels(2, 3));
  await act(async () => done());
  await waitFor(() => expect(shown()).toEqual(labels(1, 2, 3, 4)));
  expect(screen.queryByText("Cleared balance")).toBeNull();
  expect(ticked()).toEqual([]);
});

it("goes on with the same rows and ticks when Finish fails", async () => {
  vi.mocked(bulkEditTransactions).mockRejectedValueOnce(new Error("no"));
  await open();
  start();
  await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
  tick(2);
  await press("Finish (1)");
  expect(shown()).toEqual(labels(2, 3));
  expect(ticked()).toEqual(labels(2));
  expect(screen.getByRole("button", { name: "Finish (1)" })).toBeEnabled();
});

it("takes no tick, and drops none, while Finish is saving", async () => {
  let fail = () => {};
  vi.mocked(bulkEditTransactions).mockImplementationOnce(
    () => new Promise((_, reject) => (fail = () => reject(new Error("no")))),
  );
  await open();
  start();
  await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
  tick(2);
  await press("Finish (1)");
  tick(3);
  expect(ticked()).toEqual(labels(2));
  tick(2);
  expect(ticked()).toEqual(labels(2));
  await press("All");
  expect(ticked()).toEqual(labels(2));
  // Not saved: the ticks are the reader's again.
  await act(async () => fail());
  tick(3);
  expect(ticked()).toEqual(labels(2, 3));
});

it("leaves another account's reconcile alone when Finish has saved", async () => {
  let done = () => {};
  vi.mocked(bulkEditTransactions).mockImplementationOnce(
    () => new Promise((resolve) => (done = () => resolve({ updated: 1 }))),
  );
  await open();
  start();
  await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
  tick(2);
  await press("Finish (1)");
  fireEvent.click(screen.getByRole("button", { name: /Everyday/ }));
  // Hidden: jsdom has no layout, so the menu takes its button for scrolled away.
  fireEvent.click(await screen.findByRole("menuitem", { name: "Savings", hidden: true }));
  await waitFor(() => expect(shown()).toEqual(labels(1, 2, 3, 4)));
  start();
  await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
  tick(3);
  await act(async () => done());
  await waitFor(() => expect(screen.getByRole("button", { name: "Finish (1)" })).toBeEnabled());
  expect(shown()).toEqual(labels(2, 3));
  expect(ticked()).toEqual(labels(3));
});

it("shows the reconciled rows too on request, with the same ticks, and not at the next start", async () => {
  await open();
  start();
  await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
  tick(2);
  const both = () => screen.getByRole("switch", { name: "Show reconciled too" });
  fireEvent.click(both());
  await waitFor(() => expect(shown()).toEqual(labels(1, 2, 3, 4)));
  expect(ticked()).toEqual(labels(2));
  // One reconciled before counts already, and is not marked again.
  tick(1);
  expect(cleared()).toContain("70.00");
  expect(screen.getByRole("button", { name: "Finish (1)" })).toBeTruthy();
  fireEvent.click(both());
  await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
  expect(ticked()).toEqual(labels(2));
  fireEvent.click(both());
  await press("Cancel");
  start();
  await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
  expect(both()).not.toBeChecked();
});

it("says so when nothing is left to reconcile", async () => {
  ledger = ledger.map((r) => ({ ...r, status: 2 }));
  await open();
  await waitFor(() => expect(shown()).toHaveLength(4));
  start();
  expect(await screen.findByText("Nothing left to reconcile.")).toBeTruthy();
});
