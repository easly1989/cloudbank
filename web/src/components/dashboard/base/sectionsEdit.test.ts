import { describe, expect, it } from "vitest";

import { BASE_SECTIONS, type DashboardSections } from "./sections";
import {
  addSection,
  dropEmptyRows,
  findSection,
  moveSection,
  rowOf,
  setColumns,
  setConfig,
  removeSection,
  setFiguresHidden,
  toggleHidden,
} from "./sectionsEdit";

const types = (l: DashboardSections) => l.rows.map((r) => r.sections.map((s) => s.type));

describe("moveSection", () => {
  it("reorders within a row", () => {
    const next = moveSection(BASE_SECTIONS, "cashflow", { row: 0 }, 1);
    expect(types(next)[0]).toEqual(["forecast", "cashflow"]);
  });

  it("moves across rows, before the section at the index", () => {
    const next = moveSection(BASE_SECTIONS, "latest", { row: 0 }, 1);
    expect(types(next)[0]).toEqual(["cashflow", "latest", "forecast"]);
    expect(types(next)[3]).toEqual(["upcoming"]);
  });

  it("makes a new row, and leaves the emptied one until dropEmptyRows", () => {
    const next = moveSection(BASE_SECTIONS, "accounts", { newRow: true });
    expect(next.rows).toHaveLength(5);
    expect(types(next)[2]).toEqual([]);
    expect(types(next)[4]).toEqual(["accounts"]);
    const clean = dropEmptyRows(next);
    expect(types(clean)).toEqual([
      ["cashflow", "forecast"],
      ["spending", "budget"],
      ["upcoming", "latest"],
      ["accounts"],
    ]);
  });

  it("keeps every section once", () => {
    const next = dropEmptyRows(moveSection(BASE_SECTIONS, "spending", { row: 3 }));
    expect(types(next).flat().sort()).toEqual(types(BASE_SECTIONS).flat().sort());
    expect(rowOf(next, "spending")).toBe(3);
  });
});

describe("edits", () => {
  it("sets a row's columns", () => {
    const set = setColumns(BASE_SECTIONS, 0, 3);
    expect(set.rows[0].columns).toBe(3);
    expect(setColumns(set, 0, 2).rows[0].columns).toBe(2);
  });

  it("toggles hidden", () => {
    const hidden = toggleHidden(BASE_SECTIONS, "budget");
    expect(hidden.rows[1].sections[1].hidden).toBe(true);
    expect("hidden" in toggleHidden(hidden, "budget").rows[1].sections[1]).toBe(false);
  });

  it("sets a setting, and removes it with the config", () => {
    const set = setConfig(BASE_SECTIONS, "cashflow", "months", 6);
    expect(set.rows[0].sections[0].config).toEqual({ months: 6 });
    const cleared = setConfig(set, "cashflow", "months", undefined);
    expect("config" in cleared.rows[0].sections[0]).toBe(false);
  });

  it("hides the figures", () => {
    expect(setFiguresHidden(BASE_SECTIONS, true).figuresHidden).toBe(true);
    expect("figuresHidden" in setFiguresHidden(setFiguresHidden(BASE_SECTIONS, true), false)).toBe(
      false,
    );
  });
});

describe("the catalogue (#902)", () => {
  it("adds a section in a new last row", () => {
    const { layout, key } = addSection(BASE_SECTIONS, "goals");
    expect(key).toBe("goals");
    expect(layout.rows).toHaveLength(BASE_SECTIONS.rows.length + 1);
    expect(layout.rows.at(-1)).toEqual({ sections: [{ type: "goals" }] });
  });

  it("adds one account twice, each with its own id and its own choice", () => {
    const one = addSection(BASE_SECTIONS, "account");
    const two = addSection(one.layout, "account");
    expect([one.key, two.key]).toEqual(["account-1", "account-2"]);
    let layout = setConfig(two.layout, one.key, "accountId", 4);
    layout = setConfig(layout, two.key, "accountId", 9);
    expect(findSection(layout, "account-1")?.config).toEqual({ accountId: 4 });
    expect(findSection(layout, "account-2")?.config).toEqual({ accountId: 9 });
    // It moves like any other, by its own id.
    const moved = dropEmptyRows(moveSection(layout, "account-2", { row: 0 }, 0));
    expect(moved.rows[0].sections[0].id).toBe("account-2");
    expect(rowOf(moved, "account-1")).toBe(4);
    expect(toggleHidden(moved, "account-1").rows[4].sections[0].hidden).toBe(true);
  });

  it("removes a section, and its row when it was alone", () => {
    const { layout, key } = addSection(BASE_SECTIONS, "category");
    expect(removeSection(layout, key)).toEqual(BASE_SECTIONS);
  });
});
