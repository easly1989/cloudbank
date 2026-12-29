// What a transfer is made of in the add panel: the figures, the validity rule,
// the body sent, and how a stored transfer fills the fields. The schedule sheet
// starts on the same accounts.

import { type Account, type Transfer, type TransferInput } from "../api/client";
import { minorToInput } from "../money";

type ParseAmount = (input: string, fracDigits: number, decimalChar: string) => number | null;

/** A new transfer starts on the open account and the first other open one. */
export function startAccounts(accounts: Account[], openId: number) {
  const to = accounts.find((a) => a.id !== openId && !a.closed);
  return { fromId: String(openId), toId: to ? String(to.id) : null };
}

/** The two accounts, whether they differ in currency, and the amounts typed. */
export function transferFigures(
  accounts: Account[],
  fromId: string | null,
  toId: string | null,
  fromAmount: string,
  toAmount: string,
  parse: ParseAmount,
) {
  const fromAccount = accounts.find((a) => String(a.id) === fromId);
  const toAccount = accounts.find((a) => String(a.id) === toId);
  const crossCurrency =
    !!fromAccount && !!toAccount && fromAccount.currencyId !== toAccount.currencyId;
  const fromMinor = fromAccount
    ? (parse(fromAmount, fromAccount.currencyFracDigits, fromAccount.currencyDecimalChar) ?? 0)
    : 0;
  const toMinor = toAccount
    ? (parse(toAmount, toAccount.currencyFracDigits, toAccount.currencyDecimalChar) ?? 0)
    : 0;
  return { fromAccount, toAccount, crossCurrency, fromMinor, toMinor };
}

export type TransferFigures = ReturnType<typeof transferFigures>;

export function transferInvalid(
  date: string,
  fromId: string | null,
  toId: string | null,
  f: TransferFigures,
) {
  return (
    !date ||
    !fromId ||
    !toId ||
    fromId === toId ||
    f.fromMinor <= 0 ||
    (f.crossCurrency && f.toMinor <= 0)
  );
}

export function transferBody(
  fromId: string | null,
  toId: string | null,
  date: string,
  f: TransferFigures,
  memo: string,
  status: string,
  tags: string[] | undefined,
): TransferInput {
  return {
    fromAccountId: Number(fromId),
    toAccountId: Number(toId),
    date,
    fromAmount: f.fromMinor,
    toAmount: f.crossCurrency ? f.toMinor : undefined,
    memo,
    status: Number(status),
    tags,
  };
}

/** The field values of a stored transfer; a copy starts unreconciled. */
export function transferSeed(loaded: Transfer, accounts: Account[], copy: boolean) {
  const from = accounts.find((a) => a.id === loaded.fromAccountId);
  const to = accounts.find((a) => a.id === loaded.toAccountId);
  return {
    fromId: String(loaded.fromAccountId),
    toId: String(loaded.toAccountId),
    date: loaded.date,
    fromAmount: from
      ? minorToInput(loaded.fromAmount, from.currencyFracDigits, from.currencyDecimalChar)
      : "",
    toAmount: to
      ? minorToInput(loaded.toAmount, to.currencyFracDigits, to.currencyDecimalChar)
      : "",
    memo: loaded.memo,
    tags: loaded.tags,
    status: copy ? "0" : String(loaded.status),
  };
}
