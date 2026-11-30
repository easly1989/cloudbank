import { describe, expect, it } from "vitest";
import type { RegisterRow } from "../api/client";
import { parseAmountSmart } from "../money";
import { mergeWindows, parseTypedDate, searchQueries } from "./mergeSearch";

const DMY = "25/12/2031";
const MDY = "12/25/2031";
const parse = (s: string) => parseAmountSmart(s, 2);
const rows = (...r: [number, string][]) => r.map(([id, date]) => ({ id, date }) as RegisterRow);

describe("parseTypedDate", () => {
  it("reads the reader's format and ISO", () => {
    expect(parseTypedDate("05/11/2026", DMY)).toBe("2026-11-05");
    expect(parseTypedDate("05/11/2026", MDY)).toBe("2026-05-11");
    expect(parseTypedDate("2026-11-05", DMY)).toBe("2026-11-05");
  });
  it("rejects what is not a whole real date", () => {
    expect(parseTypedDate("31/02/2026", DMY)).toBeNull();
    expect(parseTypedDate("05/11", DMY)).toBeNull();
    expect(parseTypedDate("05/11/26", DMY)).toBeNull();
    expect(parseTypedDate("lunch", DMY)).toBeNull();
  });
});

describe("searchQueries", () => {
  it("is the newest rows when nothing is typed", () => {
    expect(searchQueries("", parse, DMY)).toEqual([""]);
  });
  it("adds both signs of a typed amount", () => {
    expect(searchQueries("-12,50", parse, DMY)).toEqual([
      "q=-12%2C50",
      "amountMin=1250&amountMax=1250",
      "amountMin=-1250&amountMax=-1250",
    ]);
  });
  it("adds the typed day", () => {
    expect(searchQueries("05/11/2026", parse, DMY)).toEqual([
      "q=05%2F11%2F2026",
      "from=2026-11-05&to=2026-11-05",
    ]);
  });
  it("reads a dotted date as a day, not an amount", () => {
    expect(searchQueries("05.11.2026", parse, DMY)).toEqual([
      "q=05.11.2026",
      "from=2026-11-05&to=2026-11-05",
    ]);
  });
  it("asks for no amount the server cannot read", () => {
    expect(searchQueries("99999999999999999999", parse, DMY)).toEqual(["q=99999999999999999999"]);
  });
  it("leaves words to the text search", () => {
    expect(searchQueries("shop 2", parse, DMY)).toEqual(["q=shop+2"]);
  });
});

describe("mergeWindows", () => {
  it("is newest first, without duplicates, capped", () => {
    const a = rows([1, "2026-11-01"], [3, "2026-11-05"]);
    const b = rows([3, "2026-11-05"], [4, "2026-11-05"], [2, "2026-11-09"]);
    expect(mergeWindows([a, b], 3).map((r) => r.id)).toEqual([2, 4, 3]);
  });
});
