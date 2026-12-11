import { describe, expect, it } from "vitest";

import { phoneAction } from "./phoneAttention";

describe("phoneAction", () => {
  it("sends overdue bills of one account to its register", () => {
    expect(phoneAction("overdueBills", "/schedules", [{ accountId: 7 }, { accountId: 7 }])).toEqual(
      {
        to: "/transactions?account=7",
        label: "dashboard.base.attention.toRegister",
      },
    );
  });

  it("keeps Scheduled when the bills are in several accounts or in none", () => {
    const scheduled = { to: "/schedules", label: "nav.schedules" };
    expect(phoneAction("overdueBills", "/schedules", [{ accountId: 7 }, { accountId: 8 }])).toEqual(
      scheduled,
    );
    expect(phoneAction("overdueBills", "/schedules", [{ accountId: null }])).toEqual(scheduled);
    expect(phoneAction("overdueBills", "/schedules", [])).toEqual(scheduled);
  });

  it("names the other lines' buttons for where they go", () => {
    expect(phoneAction("needsCategory", "/review?from=dashboard", [])).toEqual({
      to: "/review?from=dashboard",
      label: "nav.review",
    });
    expect(phoneAction("overBudget", "/budget", []).label).toBe("nav.budget");
    expect(phoneAction("goalsReached", "/goals", []).label).toBe("nav.goals");
    expect(phoneAction("savingsProposal", "/insights", []).label).toBe("nav.aiInsights");
  });
});
