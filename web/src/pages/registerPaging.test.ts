import { describe, expect, it } from "vitest";

import type { ReconciledMark, RegisterRow, RegisterWindow } from "../api/client";
import { emptyFilters } from "./registerFilterModel";
import {
  filterParams,
  loadedMarks,
  loadedRows,
  pagedCleared,
  pagesFor,
  selectionRows,
  shiftRange,
  sortParams,
  startAccount,
} from "./registerPaging";

// The page and the prefetch at startup both open on this account (#849).
describe("startAccount", () => {
  const accounts = [
    { id: 1, closed: false },
    { id: 2, closed: false },
    { id: 3, closed: true },
  ];

  it("keeps the account asked for while it is there, else takes the first", () => {
    expect(startAccount(accounts, "2", false, null)).toBe("2");
    expect(startAccount(accounts, "9", false, null)).toBe("1");
    expect(startAccount(accounts, null, false, 2)).toBe("1");
    expect(startAccount([], "9", false, null)).toBe("9");
  });

  it("opens a new entry from outside on the default account, unless it is closed", () => {
    expect(startAccount(accounts, null, true, 2)).toBe("2");
    expect(startAccount(accounts, null, true, 3)).toBe("1");
  });
});

const row = (id: number) => ({ id }) as RegisterRow;
const page = (offset: number, ids: number[]) =>
  ({ offset, rows: ids.map(row), total: 0, hiddenNewer: 0 }) as unknown as RegisterWindow;

// 15 March 2026, local time: the presets resolve against the reader's calendar.
const now = new Date(2026, 2, 15);

describe("filterParams", () => {
  it("sends today and nothing else when no filter is on", () => {
    expect(filterParams(emptyFilters, now).toString()).toBe("today=2026-03-15");
  });

  it("sends every facet as the server reads it", () => {
    const p = filterParams(
      {
        ...emptyFilters,
        preset: "thisMonth",
        status: 0,
        payeeId: 4,
        categoryId: 9,
        tags: ["home", "car"],
        amountMin: 0,
        amountMax: -500,
        text: "  coffee  ",
        hideFuture: true,
        transfers: "none",
        noFlags: true,
        uncategorised: true,
      },
      now,
    );
    expect(Object.fromEntries(p)).toEqual({
      today: "2026-03-15",
      from: "2026-03-01",
      to: "2026-03-31",
      // Zero is a filter, not an absent one.
      status: "0",
      payeeId: "4",
      categoryId: "9",
      tag: "car",
      amountMin: "0",
      amountMax: "-500",
      q: "coffee",
      hideFuture: "true",
      transfers: "none",
      noFlags: "true",
      uncategorised: "true",
    });
    expect(p.getAll("tag")).toEqual(["home", "car"]);
  });

  it("keeps a custom range as typed, and an open end open", () => {
    const p = filterParams({ ...emptyFilters, preset: "custom", from: "2025-01-01" }, now);
    expect(p.get("from")).toBe("2025-01-01");
    expect(p.has("to")).toBe(false);
  });

  it("cuts the search to the 200 characters the server takes", () => {
    const q = filterParams({ ...emptyFilters, text: "è".repeat(250) }, now).get("q")!;
    expect([...q]).toHaveLength(200);
  });
});

describe("sortParams", () => {
  it("sends a sortable column and its direction", () => {
    expect(sortParams({ id: "amount", desc: true }).toString()).toBe("sort=amount&desc=true");
    expect(sortParams({ id: "payee", desc: false }).toString()).toBe("sort=payee");
  });

  it("sends nothing for the register's own order or a column it cannot sort", () => {
    expect(sortParams(null).toString()).toBe("");
    expect(sortParams({ id: "tags", desc: false }).toString()).toBe("");
  });
});

describe("pagesFor", () => {
  const n = (r: { pages: number[]; onScreen: Set<number> }) => ({
    pages: r.pages,
    onScreen: [...r.onScreen],
  });

  it("asks for the first page and its margin until the total is known", () => {
    expect(n(pagesFor(0, 20, null))).toEqual({ pages: [0, 1], onScreen: [0] });
    expect(n(pagesFor(0, 20, 0))).toEqual({ pages: [0], onScreen: [0] });
  });

  it("adds a page's worth of rows either side of the screen", () => {
    expect(n(pagesFor(0, 20, 450))).toEqual({ pages: [0, 1], onScreen: [0] });
    expect(n(pagesFor(50_010, 50_030, 100_000))).toEqual({
      pages: [249, 250, 251],
      onScreen: [250],
    });
  });

  it("asks for both pages when the screen straddles them, and none past the end", () => {
    expect(n(pagesFor(190, 210, 100_000))).toEqual({ pages: [0, 1, 2], onScreen: [0, 1] });
    expect(n(pagesFor(430, 449, 450))).toEqual({ pages: [1, 2], onScreen: [2] });
  });
});

describe("loadedRows", () => {
  it("places each answered page at its offset, and leaves the rest as placeholders", () => {
    const { rows, index, at } = loadedRows([page(0, [10, 11]), page(400, [50, 51, 52])]);
    expect(rows.map((r) => r.id)).toEqual([10, 11, 50, 51, 52]);
    expect(index).toEqual([0, 1, 400, 401, 402]);
    expect(at.get(1)).toBe(1);
    expect(at.get(401)).toBe(3);
    // Not loaded: the ledger draws a placeholder there.
    expect(at.get(2)).toBeUndefined();
    expect(at.get(200)).toBeUndefined();
  });

  it("shows a row that crossed a page's edge once, from the page answered last", () => {
    // Row 11 moved up onto page 0 after page 1, answered earlier, still had it.
    const { rows, index } = loadedRows([page(0, [9, 10, 11]), page(3, [11, 12])], [20, 10]);
    expect(rows.map((r) => r.id)).toEqual([9, 10, 11, 12]);
    expect(index).toEqual([0, 1, 2, 4]);
  });
});

describe("loadedMarks", () => {
  const mark = (before: number, count = 1, closesLedger = false): ReconciledMark => ({
    before,
    count,
    from: "2026-02-01",
    to: "2026-02-01",
    closesLedger,
  });
  const marked = (offset: number, ids: number[], total: number, marks: ReconciledMark[]) =>
    ({ ...page(offset, ids), total, reconciledMarks: marks }) as RegisterWindow;

  it("lays every page's lines at their place in the ledger, the last one after the end", () => {
    const got = loadedMarks(
      [
        marked(0, [1, 2], 4, [mark(0), mark(1, 3)]),
        marked(2, [3, 4], 4, [mark(2), mark(4, 2, true)]),
      ],
      [1, 2],
      4,
    );
    expect([...got.keys()].sort()).toEqual([0, 1, 2, 4]);
    expect(got.get(1)!.count).toBe(3);
    expect(got.get(4)!.closesLedger).toBe(true);
  });

  it("takes only the lines a page speaks for, the newest answer where two do", () => {
    const got = loadedMarks(
      [
        // An old last page of a ledger that has grown: its line after the end
        // is now mid-ledger, on rows the newer page holds.
        marked(2, [3, 4], 4, [mark(4, 1, true)]),
        marked(0, [1, 2, 3, 4, 5, 6], 6, [mark(1, 5)]),
        marked(0, [1, 2], 6, [mark(1, 2)]),
      ],
      [1, 3, 2],
      6,
    );
    expect([...got.keys()]).toEqual([1]);
    expect(got.get(1)!.count).toBe(5);
  });

  it("is empty for pages without lines", () => {
    expect(loadedMarks([page(0, [1])], [], 1).size).toBe(0);
  });
});

describe("shiftRange", () => {
  // Loaded: rows 10 to 14 at ledger 0 to 4, then 20 and 21 at 200 and 201.
  const ids = [10, 11, 12, 13, 14, 20, 21];
  const index = [0, 1, 2, 3, 4, 200, 201];

  it("takes the loaded rows when they hold every row between the two", () => {
    expect(shiftRange(ids, index, 13, 11, null)).toEqual({ ids: [11, 12, 13], anchor: 11 });
    expect(shiftRange(ids, index, 10, 12, null)).toEqual({ ids: [10, 11, 12], anchor: 12 });
    // No anchor: the cursor, then the row clicked alone.
    expect(shiftRange(ids, index, 12, null, 14)).toEqual({ ids: [12, 13, 14], anchor: 14 });
    expect(shiftRange(ids, index, 12, null, null)).toEqual({ ids: [12], anchor: 12 });
  });

  it("asks the server when a row between is not loaded, or the anchor is not", () => {
    expect(shiftRange(ids, index, 20, 12, null)).toBeUndefined();
    expect(shiftRange(ids, index, 12, 99, 14)).toBeUndefined();
    expect(shiftRange(ids, index, 12, null, 99)).toBeUndefined();
  });

  it("over every row, falls back from a gone anchor to the cursor, else says so", () => {
    const every = [10, 11, 12, 13, 14, 15, 16];
    expect(shiftRange(every, null, 15, 11, null)).toEqual({
      ids: [11, 12, 13, 14, 15],
      anchor: 11,
    });
    expect(shiftRange(every, null, 12, 99, 14)).toEqual({ ids: [12, 13, 14], anchor: 14 });
    expect(shiftRange(every, null, 12, 99, null)).toBeNull();
    expect(shiftRange(every, null, 99, 11, null)).toBeNull();
  });
});

describe("selectionRows", () => {
  it("turns the server's columns into rows, in the ledger's order", () => {
    const rows = selectionRows(
      {
        ids: [3, 1, 2],
        amounts: [-500, 1200, -1],
        statuses: [2, 0, 1],
        transfers: { 1: 7 },
        splits: [2],
      },
      4,
    );
    expect([...rows.keys()]).toEqual([3, 1, 2]);
    expect(rows.get(3)).toEqual({
      accountId: 4,
      amount: -500,
      status: 2,
      transferId: null,
      isSplit: false,
    });
    expect(rows.get(1)).toEqual({
      accountId: 4,
      amount: 1200,
      status: 0,
      transferId: 7,
      isSplit: false,
    });
    expect(rows.get(2)).toEqual({
      accountId: 4,
      amount: -1,
      status: 1,
      transferId: null,
      isSplit: true,
    });
  });
});

describe("pagedCleared", () => {
  it("comes to the cleared balance over the whole account", () => {
    const initial = 1000;
    const ledger = [
      { id: 1, amount: -200, status: 2 }, // reconciled, not picked
      { id: 2, amount: 50, status: 2 }, // reconciled and picked
      { id: 3, amount: -30, status: 1 }, // cleared, picked
      { id: 4, amount: -7, status: 0 }, // picked
      { id: 5, amount: 400, status: 0 }, // neither
    ];
    const selected = new Set([2, 3, 4]);
    const whole = ledger.reduce(
      (s, r) => (r.status === 2 || selected.has(r.id) ? s + r.amount : s),
      initial,
    );
    const reconciled = ledger.reduce((s, r) => (r.status === 2 ? s + r.amount : s), initial);
    const picked = ledger.filter((r) => selected.has(r.id));
    expect(pagedCleared(picked, reconciled)).toBe(whole);
  });
});
