import { describe, expect, it } from "vitest";

import { packRows, placements } from "./entryFields";

describe("placements", () => {
  it("puts the payee and what a transaction needs in view, and the rest under More details", () => {
    const p = placements(undefined);
    expect(Object.keys(p).filter((k) => p[k as keyof typeof p] === "base")).toEqual([
      "payee",
      "category",
      "date",
      "account",
      "status",
    ]);
  });

  it("keeps a saved choice and ignores values it does not know", () => {
    const p = placements({ payee: "more", memo: "base", date: "hidden" });
    expect(p.payee).toBe("more");
    expect(p.memo).toBe("base");
    expect(p.date).toBe("base");
  });
});

describe("packRows", () => {
  it("pairs narrow fields and gives wide ones a row, in the sheet's order", () => {
    expect(packRows(["status", "category", "account", "date"])).toEqual([
      ["category", "date"],
      ["account", "status"],
    ]);
    expect(packRows(["tags", "memo", "info", "vehicle", "paymentMode"])).toEqual([
      ["memo"],
      ["paymentMode", "info"],
      ["vehicle", "tags"],
    ]);
  });

  it("gives a narrow field left without a partner the row to itself", () => {
    expect(packRows(["date", "memo", "payee", "info", "tags"])).toEqual([
      ["payee"],
      ["date"],
      ["memo"],
      ["info", "tags"],
    ]);
  });
});
