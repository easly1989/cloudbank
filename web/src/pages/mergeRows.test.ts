import { describe, expect, it } from "vitest";
import type { Transaction } from "../api/client";
import {
  bankFirst,
  choose,
  currentPicks,
  defaultPicks,
  keepOwn,
  lockedField,
  mergeBlock,
  mergedRow,
  takeFromOther,
  type Side,
} from "./mergeRows";

const row = (over: Partial<Transaction>): Transaction => ({
  id: 1,
  accountId: 1,
  date: "2026-11-26",
  amount: -1299,
  paymentMode: 0,
  status: 0,
  info: "",
  memo: "",
  isSplit: false,
  tags: [],
  createdAt: "",
  updatedAt: "",
  ...over,
});

// The bank's row and the one typed by hand for the same spending (#786).
const bank = row({
  id: 7,
  importRef: "eb:1",
  status: 1,
  payeeId: 3,
  memo: "PAG SU POS ESTERO EFFETTUATO IL 22/11/2026 PP*HUMBLEBUNDL 35314369001",
});
const hand = row({
  id: 9,
  date: "2026-11-29",
  payeeId: 4,
  categoryId: 5,
  memo: "Humble Choice",
  tags: ["subscriptions"],
});

describe("merging two rows", () => {
  it("puts the bank's row first: a bank ref, then a mail's, then the older row", () => {
    expect(bankFirst(hand, bank)).toEqual([bank, hand]);
    const mail = row({ id: 2, importRef: "mail:x" });
    expect(bankFirst(mail, bank)).toEqual([bank, mail]);
    expect(bankFirst(hand, mail)).toEqual([mail, hand]);
    expect(bankFirst(hand, row({ id: 3 }))[0].id).toBe(3);
  });

  it("takes date, amount and status from the bank, the words from the more complete row", () => {
    // The hand row has all four words, the bank two: the hand memo wins even
    // though the bank's is longer.
    expect(defaultPicks([bank, hand])).toEqual({
      date: 0,
      amount: 0,
      status: 0,
      payee: 1,
      category: 1,
      memo: 1,
      vehicle: 1,
      info: 1,
      paymentMode: 1,
      tags: 1,
    });
  });

  it("fills a word the more complete row lacks from the other, and breaks a tie towards the other row", () => {
    const sparse = row({ id: 9, categoryId: 5, tags: ["a"], memo: "" });
    // Two words each: a tie goes to the other row, but its memo is empty.
    expect(defaultPicks([bank, sparse])).toMatchObject({ payee: 0, category: 1, memo: 0, tags: 1 });
  });

  it("sends only the fields that differ and come from the other row", () => {
    const picks = defaultPicks([bank, hand]);
    expect(takeFromOther([bank, hand], picks)).toEqual(["payee", "category", "memo", "tags"]);
    const same = { ...hand, payeeId: 3 };
    expect(takeFromOther([bank, same], picks)).not.toContain("payee");
    expect(mergedRow([bank, hand], picks)).toMatchObject({
      id: 7,
      date: "2026-11-26",
      importRef: "eb:1",
      memo: "Humble Choice",
      categoryId: 5,
    });
  });

  it("starts cleared when only one of the two is, whichever is kept", () => {
    const status = (a: number, b: number, keep?: Side) =>
      defaultPicks(
        [
          { ...bank, status: a },
          { ...hand, status: b },
        ],
        keep,
      ).status;
    for (const keep of [undefined, 0, 1] as const) {
      expect(status(1, 0, keep)).toBe(0);
      expect(status(0, 1, keep)).toBe(1);
      // A reminder and a void one are not more or less than cleared.
      for (const other of [3, 4]) expect(status(1, other, keep)).toBe(keep ?? 0);
    }
    // Nor with another amount: the bank did not book that one.
    const [held, booked] = [
      { ...bank, status: 0, amount: -5000 },
      { ...hand, status: 1, amount: -4800 },
    ];
    expect(defaultPicks([held, booked])).toMatchObject({ amount: 0, status: 0 });
    // The reader's own choice stays.
    expect(currentPicks([bank, hand], { status: 1 }).status).toBe(1);
  });

  it("starts from the row to keep, and fills a word it lacks from the other (#999)", () => {
    expect(defaultPicks([bank, hand], 0)).toMatchObject({ date: 0, payee: 0, memo: 0, tags: 1 });
    expect(defaultPicks([bank, { ...hand, memo: " " }], 1)).toEqual({
      date: 1,
      amount: 1,
      status: 0, // the bank row is cleared, the kept one is not
      payee: 1,
      category: 1,
      memo: 0,
      vehicle: 1,
      info: 1,
      paymentMode: 1,
      tags: 1,
    });
  });

  it.each<[Side, Side]>([
    [0, 1],
    [1, 0],
  ])("keeps date, amount and status of the only reconciled row, %i", (side, keep) => {
    const pair: [Transaction, Transaction] = [
      { ...bank, status: side === 0 ? 2 : 1 },
      { ...hand, status: side === 1 ? 2 : 0 },
    ];
    // Whichever row is kept, and whatever was chosen before it was reconciled.
    const picks = currentPicks(pair, { date: keep, payee: keep }, keep);
    expect(picks).toMatchObject({ date: side, amount: side, status: side, payee: keep });
    expect(lockedField(pair, "date")).toBe(true);
    expect(lockedField(pair, "payee")).toBe(false);
    // Equal in both: nothing to explain.
    expect(lockedField(pair, "amount")).toBe(false);
  });

  it("locks nothing when both rows are reconciled, or neither is", () => {
    for (const status of [1, 2]) {
      const pair: [Transaction, Transaction] = [
        { ...bank, status },
        { ...hand, status },
      ];
      expect(currentPicks(pair, { date: 1 }).date).toBe(1);
      expect(lockedField(pair, "date")).toBe(false);
    }
  });

  it("takes vehicle, info and payment mode from the row that has them", () => {
    const pair: [Transaction, Transaction] = [
      { ...bank, info: "ref 1", paymentMode: 6 },
      { ...hand, paymentMode: 4, vehicleId: 8 },
    ];
    // The register: what a person filled in, else the bank's.
    const picks = currentPicks(pair, {});
    expect(picks).toMatchObject({ vehicle: 1, info: 0, paymentMode: 1 });
    expect(keepOwn(pair, picks)).toEqual(["info"]);
    // Keep this on the bank's.
    expect(currentPicks(pair, {}, 0)).toMatchObject({ vehicle: 1, info: 0, paymentMode: 0 });
  });

  it("never parts a vehicle from the memo with its figures", () => {
    const fill = { ...hand, vehicleId: 8, memo: "D = 45210 v=38,2" };
    const pair: [Transaction, Transaction] = [bank, fill];
    expect(currentPicks(pair, {}, 0)).toMatchObject({ vehicle: 1, memo: 1, payee: 0 });
    expect(choose(pair, "memo", 0)).toEqual({ memo: 0, vehicle: 0 });
    expect(choose(pair, "payee", 0)).toEqual({ payee: 0 });
    // Without figures, or with one vehicle on both, each is a choice of its own.
    for (const other of [
      { ...fill, memo: "Shell" },
      { ...fill, vehicleId: undefined },
    ])
      expect(choose([bank, other], "memo", 0)).toEqual({ memo: 0 });
    expect(choose([{ ...bank, vehicleId: 8 }, fill], "memo", 0)).toEqual({ memo: 0 });
  });

  it("says why a pair cannot be merged", () => {
    expect(mergeBlock([bank, hand])).toBeNull();
    expect(mergeBlock([bank, { ...hand, transferId: 1 }])).toBe("transfer");
    expect(mergeBlock([bank, { ...hand, isSplit: true }])).toBe("split");
    expect(mergeBlock([bank, { ...hand, accountId: 2 }])).toBe("accounts");
  });
});
