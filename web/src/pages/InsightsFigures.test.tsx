import { MantineProvider } from "@mantine/core";
import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import type { AIReport } from "../api/ai";
import i18n from "../i18n";
import { InsightsFigures } from "./InsightsFigures";

const report = (kind: AIReport["kind"]) =>
  ({
    id: 1,
    kind,
    period: "2026-11",
    body: "",
    model: "m",
    feedback: 0,
    createdAt: "2026-12-01T07:00:00Z",
    basis: {
      kind,
      period: "2026-11",
      currency: {
        code: "EUR",
        symbol: "€",
        symbolPrefix: false,
        decimalChar: ",",
        groupChar: ".",
        fracDigits: 2,
      },
      figures: { income: 245000, expense: 169820, net: 75180 },
      prev: { income: 0, expense: 0, net: 0 },
      avg: { income: 245000, expense: 203770, net: 41230 },
      categories: [],
      largest: [],
      overBudget: [],
      bills: [],
    },
  }) as AIReport;

const show = (r: AIReport) =>
  render(
    <MantineProvider>
      <InsightsFigures report={r} />
    </MantineProvider>,
  );

describe("InsightsFigures", () => {
  beforeAll(() => i18n.changeLanguage("en"));

  it("leads with what was kept, each figure over its six-month average", () => {
    show(report("monthly"));
    expect(screen.getByTestId("insights-net")).toHaveTextContent("751,80");
    const terms = screen.getAllByRole("term").map((el) => el.textContent);
    expect(terms).toEqual(["Net", "Expenses", "Income"]);
    expect(screen.getByText(/6-month average 2\.037,70/)).toBeInTheDocument();
  });

  it("says no average for a year, which has none", () => {
    show(report("yearly"));
    expect(screen.queryByText(/average/)).not.toBeInTheDocument();
    expect(screen.getByText(/1\.698,20/)).toBeInTheDocument();
  });
});
