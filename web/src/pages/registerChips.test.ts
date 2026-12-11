import { describe, expect, it } from "vitest";

import { registerChips } from "./registerChips";
import { emptyFilters } from "./registerFilterModel";

const t = (key: string) => ({ "filters.chip.amountMin": "Minimum amount" })[key] ?? key;
const values = {
  payee: (id: number) => (id === 7 ? "Supermarket" : undefined),
  category: (id: number) => (id === 3 ? "Food › Groceries" : undefined),
  status: (st: number) => `status ${st}`,
  amount: (minor: number) => `${(minor / 100).toFixed(2)} €`,
};

describe("registerChips", () => {
  const f = { ...emptyFilters, payeeId: 7, categoryId: 3, status: 1, amountMin: -10000 };

  it("names what a phone's chip keeps", () => {
    const labels = registerChips(f, () => {}, t, values).map((c) => c.label);
    expect(labels).toEqual([
      "status 1",
      "Supermarket",
      "Food › Groceries",
      "Minimum amount -100.00 €",
    ]);
  });

  it("keeps the filter's name without values, and when a name is unknown", () => {
    expect(registerChips(f, () => {}, t).map((c) => c.label)).toEqual([
      "filters.chip.status",
      "filters.chip.payee",
      "filters.chip.category",
      "Minimum amount",
    ]);
    const unknown = registerChips({ ...emptyFilters, payeeId: 99 }, () => {}, t, values);
    expect(unknown[0].label).toBe("filters.chip.payee");
  });
});
