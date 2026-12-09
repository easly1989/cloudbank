import { describe, expect, it } from "vitest";

import { BASE_SECTIONS, readSections, rowColumns } from "./sections";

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

describe("rowColumns", () => {
  it("weighs the sections, or splits evenly when the user chose a count", () => {
    expect(rowColumns(BASE_SECTIONS.rows[0])).toBe("minmax(0, 2fr) minmax(0, 1fr)");
    expect(rowColumns({ columns: 3, sections: [{ type: "latest" }] })).toBe(
      "repeat(3, minmax(0, 1fr))",
    );
  });
});
