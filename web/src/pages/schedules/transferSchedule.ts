import type { Account } from "../../api/client";

/**
 * Why a transfer schedule cannot be saved between these two accounts, or null.
 * A schedule posts one figure on both sides, so it cannot cross currencies
 * (the server refuses it too).
 */
export function transferScheduleError(
  accounts: Account[],
  fromId: string | null,
  toId: string | null,
): "same" | "currency" | null {
  if (!fromId || !toId) return null;
  if (fromId === toId) return "same";
  const from = accounts.find((a) => String(a.id) === fromId);
  const to = accounts.find((a) => String(a.id) === toId);
  return from && to && from.currencyId !== to.currencyId ? "currency" : null;
}

/**
 * The template fields of a transfer: the amount is what leaves the source
 * account, so it is negative, and there is no payee or category.
 */
export function transferTemplateFields(fromId: string | null, toId: string | null, minor: number) {
  return {
    isTransfer: true,
    accountId: fromId ? Number(fromId) : null,
    toAccountId: toId ? Number(toId) : null,
    amount: -Math.abs(minor),
    payeeId: null,
    categoryId: null,
  };
}
