import { describe, expect, it } from "vitest";

import { buildAttentionItems } from "../attention";
import { phoneAction } from "./phoneAttention";

const WALLET = new Set([7, 8]);

describe("phoneAction", () => {
  it("sends overdue bills of one account to its register", () => {
    expect(
      phoneAction("overdueBills", "/schedules", [{ accountId: 7 }, { accountId: 7 }], WALLET),
    ).toEqual({ to: "/transactions?account=7", label: "dashboard.base.attention.toRegister" });
  });

  it("keeps Scheduled when there is no single register of the wallet's", () => {
    const scheduled = { to: "/schedules", label: "nav.schedules" };
    const of = (...ids: (number | null)[]) =>
      phoneAction(
        "overdueBills",
        "/schedules",
        ids.map((accountId) => ({ accountId })),
        WALLET,
      );
    expect(of(7, 8)).toEqual(scheduled); // several accounts
    expect(of(null)).toEqual(scheduled); // none
    expect(of()).toEqual(scheduled);
    expect(of(9)).toEqual(scheduled); // an account the wallet no longer has
  });

  it("names every line's button for where it goes", () => {
    const all = buildAttentionItems({
      needsCategory: 1,
      overdueBills: 1,
      overBudget: 1,
      duplicates: 1,
      goalsReached: 1,
      unusual: 1,
    }).map((i) => [i.key, i.to]);
    // The proposals' lines, added by the dashboard itself.
    all.push(["budgetProposal", "/budget"], ["savingsProposal", "/insights"]);
    const labels = Object.fromEntries(
      all.map(([key, to]) => [key, phoneAction(key, to, [], WALLET).label]),
    );
    expect(labels).toEqual({
      unusual: "nav.review",
      needsCategory: "nav.review",
      overdueBills: "nav.schedules",
      overBudget: "nav.budget",
      duplicates: "nav.review",
      goalsReached: "nav.goals",
      budgetProposal: "nav.budget",
      savingsProposal: "nav.aiInsights",
    });
  });

  it("calls a destination it does not know Open", () => {
    expect(phoneAction("somethingNew", "/elsewhere", [], WALLET)).toEqual({
      to: "/elsewhere",
      label: "settings.open",
    });
  });
});
