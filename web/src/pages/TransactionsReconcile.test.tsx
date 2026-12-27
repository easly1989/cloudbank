import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import {
  bulkDeleteTransactions,
  bulkEditTransactions,
  bulkTagTransactions,
  getRegisterSelection,
  getRegisterWindow,
  setTransactionStatus,
  type RegisterRow,
} from "../api/client";
import { type Ask, ConfirmContext } from "../components/confirmContext";
import { i18nReady } from "../i18n";
import { TransactionsPage } from "./TransactionsPage";

// An account of the server's: what it answers follows the request's own filters.
let ledger: { id: number; amount: number; status: number }[] = [];
// What the page asks, and what the reader answers.
const confirm = vi.fn<Ask>(() => Promise.resolve(false));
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
  getTransaction: vi.fn((_w: number, id: number) =>
    Promise.resolve(ledger.find((r) => r.id === id) as never),
  ),
  bulkEditTransactions: vi.fn(() => Promise.resolve({ updated: 0 })),
  bulkDeleteTransactions: vi.fn(() => Promise.resolve({ deleted: 0 })),
  bulkTagTransactions: vi.fn(() => Promise.resolve({ updated: 0 })),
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
    onEdit: (r: RegisterRow) => void;
    empty?: ReactNode;
    notice?: ReactNode;
    reconciling?: boolean;
    onBulkEdit: () => void;
    onBulkDelete: () => void;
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
      <button onClick={() => p.onToggleAll([2, 99], true)}>Unread</button>
      <button onClick={p.onBulkEdit}>Edit picked</button>
      <button onClick={p.onBulkDelete}>Delete picked</button>
      {p.reconciling && <span>badge locked</span>}
      {p.rows.map((r) => (
        <div key={r.id} data-testid="row">
          <input
            type="checkbox"
            aria-label={`tick ${r.id}`}
            checked={p.selected.has(r.id)}
            onChange={() => p.onToggleSelect(r.id)}
          />
          <button onClick={() => p.onToggleStatus(r, 2)}>{`R ${r.id}`}</button>
          <button onClick={() => p.onToggleStatus(r, 0)}>{`U ${r.id}`}</button>
          <button onClick={() => p.onEdit(r)}>{`E ${r.id}`}</button>
        </div>
      ))}
    </div>
  ),
}));

// The editor's fields are its own business: one button per change it can ask.
vi.mock("../components/BulkEditModal", () => ({
  BulkEditModal: (p: {
    opened: boolean;
    onApply: (field: string, value: number | null) => void;
    onApplyTags: (tags: string[], replace: boolean) => void;
  }) =>
    p.opened && (
      <>
        <button onClick={() => p.onApply("category", null)}>Set category</button>
        <button onClick={() => p.onApply("status", 1)}>Set cleared</button>
        <button onClick={() => p.onApply("status", 2)}>Set reconciled</button>
        <button onClick={() => p.onApplyTags(["x"], false)}>Set tags</button>
      </>
    ),
}));

// The phone's list, with the status change the page gives its rows' menu.
vi.mock("./RegisterPhoneList", () => ({
  RegisterPhoneList: (p: {
    rows: RegisterRow[];
    onToggleStatus: (r: RegisterRow, status: number) => void;
  }) =>
    p.rows.map((r) => (
      <button key={r.id} onClick={() => p.onToggleStatus(r, 0)}>{`Phone U ${r.id}`}</button>
    )),
}));
// The entry sheet: a save that marks row 2 reconciled.
vi.mock("../components/TransactionForm", () => ({
  TransactionForm: (p: { onSaved: (id: number) => void }) => (
    <button
      onClick={() => {
        ledger = ledger.map((r) => (r.id === 2 ? { ...r, status: 2 } : r));
        p.onSaved(2);
      }}
    >
      Save 2
    </button>
  ),
}));

beforeAll(async () => {
  await i18nReady;
});
beforeEach(() => {
  localStorage.clear();
  confirm.mockReset().mockResolvedValue(false);
  vi.mocked(setTransactionStatus).mockClear();
  vi.mocked(bulkEditTransactions).mockClear();
  vi.mocked(bulkDeleteTransactions).mockClear();
  vi.mocked(bulkTagTransactions).mockClear();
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
        <ConfirmContext.Provider value={confirm}>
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

it("asks before a row is taken out of reconciled, and Cancel changes nothing", async () => {
  await open();
  await waitFor(() => expect(shown()).toHaveLength(4));
  await press("U 1");
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(confirm.mock.lastCall?.[0].title).toBe("Edit a reconciled transaction?");
  expect(confirm.mock.lastCall?.[0].body).toContain("(it will be unreconciled)");
  expect(setTransactionStatus).not.toHaveBeenCalled();
  confirm.mockResolvedValue(true);
  await press("U 1");
  expect(setTransactionStatus).toHaveBeenCalledWith(1, 1, 0);
});

it("does not ask to mark a row reconciled, or to change one that is not", async () => {
  await open();
  await waitFor(() => expect(shown()).toHaveLength(4));
  await mark(2);
  await press("U 3");
  expect(confirm).not.toHaveBeenCalled();
  expect(setTransactionStatus).toHaveBeenCalledTimes(2);
});

it("tells the ledger to leave the status alone only while reconciling", async () => {
  await open();
  await waitFor(() => expect(shown()).toHaveLength(4));
  expect(screen.queryByText("badge locked")).toBeNull();
  start();
  expect(await screen.findByText("badge locked")).toBeTruthy();
});

it.each(["Set category", "Set cleared", "Set tags"])(
  "asks before the bulk edit '%s' changes reconciled rows",
  async (change) => {
    await open();
    await waitFor(() => expect(shown()).toHaveLength(4));
    await press("All");
    await press("Edit picked");
    await press(change);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.lastCall?.[0].body).toMatch(
      /^2 of the selected transactions are reconciled\. Edit anyway/,
    );
    expect(bulkEditTransactions).not.toHaveBeenCalled();
    expect(bulkTagTransactions).not.toHaveBeenCalled();
    confirm.mockResolvedValue(true);
    await press(change);
    expect(
      vi.mocked(bulkEditTransactions).mock.calls.length +
        vi.mocked(bulkTagTransactions).mock.calls.length,
    ).toBe(1);
  },
);

it("does not ask to mark rows reconciled in bulk, or to edit rows that are not", async () => {
  await open();
  await waitFor(() => expect(shown()).toHaveLength(4));
  await press("All");
  await press("Edit picked");
  await press("Set reconciled");
  expect(bulkEditTransactions).toHaveBeenCalledWith(1, [1, 2, 3, 4], "status", 2);
  tick(2);
  await press("Edit picked");
  await press("Set category");
  expect(confirm).not.toHaveBeenCalled();
});

it("says in the bulk delete question how many rows are reconciled", async () => {
  await open();
  await waitFor(() => expect(shown()).toHaveLength(4));
  await press("All");
  await press("Delete picked");
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(confirm.mock.lastCall?.[0].body).toContain(
    "\n2 of the selected transactions are reconciled.",
  );
  expect(bulkDeleteTransactions).not.toHaveBeenCalled();
});

it("claims no number when a picked row was never read", async () => {
  await open();
  await waitFor(() => expect(shown()).toHaveLength(4));
  await press("Unread");
  await press("Delete picked");
  expect(confirm.mock.lastCall?.[0].body).toContain(
    "\nSome of the selected transactions may be reconciled.",
  );
});

it("does not say an edit will unreconcile the row, as it keeps it reconciled", async () => {
  await open();
  await waitFor(() => expect(shown()).toHaveLength(4));
  await press("E 1");
  expect(confirm.mock.lastCall?.[0].body).toBe("This transaction is reconciled. Edit it anyway?");
});

it.each(["R 2", "Save 2"])(
  "counts a ticked row that '%s' marked reconciled and a status filter then hid",
  async (change) => {
    ledger = ledger.map((r) => (r.id === 3 ? { ...r, status: 1 } : r));
    await open("/transactions?st=1");
    await waitFor(() => expect(shown()).toEqual(labels(2, 3)));
    tick(2);
    tick(3);
    await press(change);
    await waitFor(() => expect(shown()).toEqual(labels(3)));
    await press("Edit picked");
    await press("Set cleared");
    expect(confirm.mock.lastCall?.[0].body).toMatch(
      /^1 of the selected transactions is reconciled\./,
    );
    expect(bulkEditTransactions).not.toHaveBeenCalled();
    await press("Delete picked");
    expect(confirm.mock.lastCall?.[0].body).toContain("1 of the selected transactions is");
  },
);

it("guards the status on a phone's list too", async () => {
  const desktop = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    ...desktop(query),
    matches: query === "(max-width: 47.99em)",
  })) as typeof window.matchMedia;
  try {
    await open();
    await press("Phone U 1");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(setTransactionStatus).not.toHaveBeenCalled();
  } finally {
    window.matchMedia = desktop;
  }
});
