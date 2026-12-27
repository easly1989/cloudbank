import { describe, expect, it } from "vitest";

import { closestAccount } from "./registerAccountFind";

const list = ["Checking", "Joint Savings", "Savings", "Società", "Travel Card", "Travel Fund"].map(
  (name, i) => ({ id: i + 1, name }),
);
const find = (typed: string, current: number | null = null) =>
  closestAccount(list, typed, current)?.name;

describe("closestAccount", () => {
  it("puts a name that starts with it before one with a word that does", () => {
    expect(find("sav")).toBe("Savings");
  });

  it("finds a later word, then any part of a name", () => {
    expect(find("fund")).toBe("Travel Fund");
    expect(find("eck")).toBe("Checking");
  });

  it("reads spaces, and not case or accents", () => {
    expect(find("TRAVEL F")).toBe("Travel Fund");
    expect(find("societa")).toBe("Società");
  });

  it("goes round the matches on the same letter again", () => {
    expect(find("t")).toBe("Travel Card");
    expect(find("tt", 5)).toBe("Travel Fund");
    expect(find("ttt", 6)).toBe("Travel Card");
  });

  it("finds nothing rather than something else", () => {
    expect(find("xyz")).toBeUndefined();
    expect(find("")).toBeUndefined();
  });
});
