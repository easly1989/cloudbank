import { describe, expect, it } from "vitest";

import {
  activeFilterCount,
  dateBounds,
  emptyFilters,
  isSortable,
  filtersToParams,
  isActive,
  parseFilters,
  withFilters,
  type Filters,
} from "./registerFilterModel";

describe("dateBounds", () => {
  it("computes this-month bounds", () => {
    const b = dateBounds(
      { ...emptyFilters, preset: "thisMonth" },
      new Date("2026-03-15T12:00:00Z"),
    );
    expect(b).toEqual({ from: "2026-03-01", to: "2026-03-31" });
  });
  it("computes this-quarter bounds", () => {
    const b = dateBounds(
      { ...emptyFilters, preset: "thisQuarter" },
      new Date("2026-03-15T12:00:00Z"),
    );
    expect(b).toEqual({ from: "2026-01-01", to: "2026-03-31" });
  });

  // These pin the timezone contract: bounds follow the user's *local* calendar
  // day. The instants below fall on a different date in UTC than they do
  // locally in most zones, which is where the old toISOString() path broke.
  it("resolves month bounds from the local day, just after local midnight", () => {
    const b = dateBounds({ ...emptyFilters, preset: "thisMonth" }, new Date(2026, 2, 1, 0, 30));
    expect(b).toEqual({ from: "2026-03-01", to: "2026-03-31" });
  });

  it("resolves month bounds from the local day, just before local midnight", () => {
    const b = dateBounds({ ...emptyFilters, preset: "thisMonth" }, new Date(2026, 2, 31, 23, 30));
    expect(b).toEqual({ from: "2026-03-01", to: "2026-03-31" });
  });

  it("splits the year into calendar halves", () => {
    const first = dateBounds({ ...emptyFilters, preset: "thisHalf" }, new Date(2026, 2, 15));
    expect(first).toEqual({ from: "2026-01-01", to: "2026-06-30" });
    const second = dateBounds({ ...emptyFilters, preset: "thisHalf" }, new Date(2026, 8, 15));
    expect(second).toEqual({ from: "2026-07-01", to: "2026-12-31" });
  });

  it("puts the turn of the half on the right side of the line", () => {
    // 30 June is the last day of the first half; 1 July the first of the second.
    expect(dateBounds({ ...emptyFilters, preset: "thisHalf" }, new Date(2026, 5, 30)).to).toBe(
      "2026-06-30",
    );
    expect(dateBounds({ ...emptyFilters, preset: "thisHalf" }, new Date(2026, 6, 1)).from).toBe(
      "2026-07-01",
    );
  });

  it("resolves year bounds across the new-year boundary", () => {
    const b = dateBounds({ ...emptyFilters, preset: "thisYear" }, new Date(2026, 0, 1, 0, 30));
    expect(b).toEqual({ from: "2026-01-01", to: "2026-12-31" });
  });

  it("ends a rolling window on the local today", () => {
    const b = dateBounds({ ...emptyFilters, preset: "last30" }, new Date(2026, 2, 31, 23, 30));
    expect(b).toEqual({ from: "2026-03-02", to: "2026-03-31" });
  });
});

describe("URL round-trip", () => {
  it("serializes and parses back to the same filters", () => {
    const f: Filters = {
      preset: "custom",
      from: "2026-01-01",
      to: "2026-02-01",
      status: 1,
      payeeId: 7,
      categoryId: 10,
      tags: ["x", "y"],
      amountMin: -5000,
      amountMax: 5000,
      text: "rent",
      hideFuture: true,
      transfers: "none",
      noFlags: true,
      uncategorised: true,
    };
    const round = parseFilters(new URLSearchParams(filtersToParams(f)));
    expect(round).toEqual(f);
  });

  it("omits default keys", () => {
    expect(filtersToParams(emptyFilters)).toEqual({});
  });
});

describe("activeFilterCount / isActive", () => {
  it("is zero (inactive) for empty filters", () => {
    expect(activeFilterCount(emptyFilters)).toBe(0);
    expect(isActive(emptyFilters)).toBe(false);
  });

  it("counts each set facet once", () => {
    const f: Filters = {
      ...emptyFilters,
      preset: "thisMonth",
      status: 1,
      tags: ["a", "b"], // still one facet
      hideFuture: true,
      uncategorised: true,
    };
    expect(activeFilterCount(f)).toBe(5);
    expect(isActive(f)).toBe(true);
  });

  it("ignores whitespace-only search text", () => {
    expect(activeFilterCount({ ...emptyFilters, text: "   " })).toBe(0);
    expect(activeFilterCount({ ...emptyFilters, text: "rent" })).toBe(1);
  });
});

describe("isSortable", () => {
  it("knows which columns can be sorted", () => {
    expect(isSortable("amount")).toBe(true);
    expect(isSortable("actions")).toBe(false);
  });
});

describe("withFilters", () => {
  it("replaces the filters and keeps what is not a filter (#624)", () => {
    const current = new URLSearchParams("account=3&new=1&q=old&st=1");
    const next = withFilters(current, new URLSearchParams("hf=1&q=coffee"));
    expect(Object.fromEntries(next)).toEqual({ account: "3", new: "1", hf: "1", q: "coffee" });
  });

  it("clears every filter when given none, and leaves the rest", () => {
    const current = new URLSearchParams("txn=9&dp=thisMonth&tg=a,b&unc=1");
    expect(withFilters(current, {}).toString()).toBe("txn=9");
  });

  it("does not change the params it was given", () => {
    const current = new URLSearchParams("new=1");
    withFilters(current, { hf: "1" });
    expect(current.toString()).toBe("new=1");
  });
});
