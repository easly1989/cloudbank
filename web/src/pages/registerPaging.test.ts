import { describe, expect, it } from "vitest";

import type { RegisterRow, RegisterWindow } from "../api/client";
import { emptyFilters } from "./registerFilterModel";
import { filterParams, loadedRows, pagesFor, sortParams } from "./registerPaging";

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

  it("asks for the first page only until the total is known", () => {
    expect(n(pagesFor(0, 20, null))).toEqual({ pages: [0], onScreen: [0] });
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
