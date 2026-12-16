import { describe, expect, it } from "vitest";

import type { Account } from "../api/client";
import { parseMinor } from "../money";
import { startAccounts, transferFigures, transferInvalid } from "./transferDraft";

const acc = (id: number, currencyId: number, closed = false) =>
  ({
    id,
    currencyId,
    closed,
    currencyFracDigits: 2,
    currencyDecimalChar: ".",
  }) as Account;

const accounts = [acc(1, 10), acc(2, 10, true), acc(3, 10), acc(4, 20)];

describe("startAccounts", () => {
  it("leaves from the open account to the first other open one", () => {
    expect(startAccounts(accounts, 3)).toEqual({ fromId: "3", toId: "1" });
    expect(startAccounts(accounts, 1)).toEqual({ fromId: "1", toId: "3" });
  });

  it("has no destination when there is no other account", () => {
    expect(startAccounts([acc(1, 10)], 1)).toEqual({ fromId: "1", toId: null });
  });
});

describe("transferFigures and transferInvalid", () => {
  it("needs only one amount within a currency", () => {
    const f = transferFigures(accounts, "1", "3", "25.50", "", parseMinor);
    expect(f.crossCurrency).toBe(false);
    expect(f.fromMinor).toBe(2550);
    expect(transferInvalid("2026-12-16", "1", "3", f)).toBe(false);
  });

  it("needs the amount received between two currencies", () => {
    const f = transferFigures(accounts, "1", "4", "25.50", "", parseMinor);
    expect(f.crossCurrency).toBe(true);
    expect(transferInvalid("2026-12-16", "1", "4", f)).toBe(true);
    const g = transferFigures(accounts, "1", "4", "25.50", "27", parseMinor);
    expect(transferInvalid("2026-12-16", "1", "4", g)).toBe(false);
  });

  it("refuses the same account, no amount and no date", () => {
    const f = transferFigures(accounts, "1", "1", "5", "", parseMinor);
    expect(transferInvalid("2026-12-16", "1", "1", f)).toBe(true);
    const none = transferFigures(accounts, "1", "3", "", "", parseMinor);
    expect(transferInvalid("2026-12-16", "1", "3", none)).toBe(true);
    expect(transferInvalid("", "1", "3", f)).toBe(true);
  });
});
