import { describe, expect, it } from "vitest";

import type { DashboardPin } from "../../api/client";
import { initialReportState } from "../reports/reportState";
import { findPin, normalSearch, pinInput, reportPin } from "./pins";

const pin = (p: Partial<DashboardPin> & Pick<DashboardPin, "kind">): DashboardPin => ({
  id: 1,
  createdAt: "2026-12-13T10:00:00Z",
  ...p,
});

describe("pins", () => {
  it("writes a report one way, its tab always there", () => {
    expect(reportPin(initialReportState)).toBe("tab=spending");
    expect(reportPin({ ...initialReportState, tab: "cashflow", period: "year" })).toBe(
      "p=year&tab=cashflow",
    );
    expect(normalSearch("tab=cashflow&p=year")).toBe(normalSearch("p=year&tab=cashflow"));
  });

  it("finds the pin of an item by kind and target", () => {
    const pins = [
      pin({ id: 1, kind: "account", accountId: 7 }),
      pin({ id: 2, kind: "goal", goalId: 7 }),
      // The server sorts and encodes the query string its own way.
      pin({ id: 3, kind: "report", report: "p=year&tab=cashflow" }),
    ];
    expect(findPin(pins, { kind: "account", id: 7 })?.id).toBe(1);
    expect(findPin(pins, { kind: "goal", id: 7 })?.id).toBe(2);
    expect(findPin(pins, { kind: "budget", id: 7 })).toBeUndefined();
    expect(findPin(pins, { kind: "report", report: "tab=cashflow&p=year" })?.id).toBe(3);
    expect(findPin(pins, { kind: "report", report: "tab=cashflow" })).toBeUndefined();
  });

  it("asks the server for the target the kind names", () => {
    expect(pinInput({ kind: "budget", id: 4 })).toEqual({ kind: "budget", categoryId: 4 });
    expect(pinInput({ kind: "report", report: "tab=spending" })).toEqual({
      kind: "report",
      report: "tab=spending",
    });
  });
});
