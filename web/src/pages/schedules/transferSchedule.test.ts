import { describe, expect, it } from "vitest";

import type { Account } from "../../api/client";
import { transferScheduleError, transferTemplateFields } from "./transferSchedule";

const accounts = [
  { id: 1, currencyId: 10 },
  { id: 2, currencyId: 10 },
  { id: 3, currencyId: 20 },
] as Account[];

describe("transferScheduleError", () => {
  it("refuses accounts in different currencies, and an account onto itself", () => {
    expect(transferScheduleError(accounts, "1", "3")).toBe("currency");
    expect(transferScheduleError(accounts, "1", "1")).toBe("same");
  });

  it("accepts two accounts in one currency, and waits for both to be chosen", () => {
    expect(transferScheduleError(accounts, "1", "2")).toBeNull();
    expect(transferScheduleError(accounts, "1", null)).toBeNull();
  });
});

describe("transferTemplateFields", () => {
  it("saves what leaves the source: negative, with no payee or category", () => {
    expect(transferTemplateFields("1", "2", 4500)).toEqual({
      isTransfer: true,
      accountId: 1,
      toAccountId: 2,
      amount: -4500,
      payeeId: null,
      categoryId: null,
    });
  });
});
