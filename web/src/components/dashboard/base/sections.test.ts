import { describe, expect, it } from "vitest";

import { ADDED_TYPES, BASE_SECTIONS, readSections, rowColumns } from "./sections";

describe("readSections", () => {
  it("is Base for anything unreadable", () => {
    expect(readSections(undefined)).toBe(BASE_SECTIONS);
    expect(readSections({ rows: "x" })).toBe(BASE_SECTIONS);
  });

  it("keeps a saved layout as it is", () => {
    const saved = {
      figuresHidden: true,
      rows: [
        { columns: 3, sections: [{ type: "latest" }, { type: "cashflow", config: { months: 6 } }] },
        { sections: [{ type: "forecast", hidden: true }] },
        {
          sections: [
            { type: "spending" },
            { type: "budget" },
            { type: "accounts" },
            { type: "upcoming" },
          ],
        },
      ],
    };
    expect(readSections(saved)).toEqual(saved);
  });

  it("drops unknown sections, repeats and empty rows, and puts missing ones back hidden", () => {
    const got = readSections({
      rows: [
        { columns: 7, sections: [{ type: "latest" }, { type: "nope" }, { type: "latest" }] },
        { sections: [] },
        { sections: [{ type: "accounts", hidden: "yes" }] },
      ],
    });
    expect(got.rows[0]).toEqual({ sections: [{ type: "latest" }] });
    expect(got.rows[1]).toEqual({ sections: [{ type: "accounts" }] });
    expect(got.rows[2].sections.map((s) => [s.type, s.hidden])).toEqual([
      ["cashflow", true],
      ["forecast", true],
      ["spending", true],
      ["budget", true],
      ["upcoming", true],
    ]);
    expect(got.rows).toHaveLength(3);
  });
});

describe("readSections and the added sections (#902)", () => {
  it("keeps one account and one category more than once, each with its id and choice", () => {
    const saved = {
      rows: [
        { sections: [{ type: "cashflow" }] },
        { sections: [{ id: "account-1", type: "account", config: { accountId: 4 } }] },
        {
          sections: [
            { id: "account-2", type: "account", config: { accountId: 9 } },
            { id: "category-1", type: "category", config: { categoryId: 3 } },
          ],
        },
        { sections: [{ type: "goals" }, { type: "note", config: { text: "hi" } }] },
      ],
    };
    const got = readSections(saved);
    expect(got.rows.slice(0, 4)).toEqual(saved.rows);
  });

  it("gives an id to a repeatable section without one, or sharing one", () => {
    const got = readSections({
      rows: [
        {
          sections: [
            { type: "account", config: { accountId: 1 } },
            { id: "account-1", type: "account", config: { accountId: 2 } },
            { id: "account-1", type: "account", config: { accountId: 3 } },
            { id: "x", type: "category" },
          ],
        },
      ],
    });
    const ids = got.rows[0].sections.map((s) => s.id);
    expect(ids[1]).toBe("account-1");
    expect(new Set(ids).size).toBe(4);
    expect(ids.every((id) => /^(account|category)-\d+$/.test(id ?? ""))).toBe(true);
    expect(got.rows[0].sections.map((s) => s.config?.accountId)).toEqual([1, 2, 3, undefined]);
  });

  it("keeps a section that is once only once, and never puts an added one back", () => {
    const got = readSections({
      rows: [{ sections: [{ type: "goals" }, { type: "goals" }, { type: "latest" }] }],
    });
    expect(got.rows[0].sections.map((s) => s.type)).toEqual(["goals", "latest"]);
    const all = got.rows.flatMap((r) => r.sections.map((s) => s.type));
    expect(all.filter((t) => t === "goals")).toHaveLength(1);
    for (const t of ["networth", "spendingMap", "note", "account", "category"])
      expect(all).not.toContain(t);
  });

  it("reads a layout saved before #902 as it was, with no ids", () => {
    const saved = {
      rows: [
        { sections: [{ type: "forecast", config: { accountId: 2 } }, { type: "cashflow" }] },
        { sections: [{ type: "spending" }, { type: "budget" }, { type: "accounts" }] },
        { sections: [{ type: "upcoming" }, { type: "latest", hidden: true }] },
      ],
    };
    const got = readSections(saved);
    expect(got).toEqual(saved);
    expect(JSON.stringify(got)).not.toContain('"id"');
  });

  it("Base has none of the added sections", () => {
    const types = BASE_SECTIONS.rows.flatMap((r) => r.sections.map((s) => s.type));
    expect(types.some((t) => (ADDED_TYPES as readonly string[]).includes(t))).toBe(false);
  });
});

describe("rowColumns", () => {
  it("weighs the sections, or splits evenly when the user chose a count", () => {
    expect(rowColumns(BASE_SECTIONS.rows[0])).toBe("minmax(0, 2fr) minmax(0, 1fr)");
    expect(rowColumns({ columns: 3, sections: [{ type: "latest" }] })).toBe(
      "repeat(3, minmax(0, 1fr))",
    );
  });
});
