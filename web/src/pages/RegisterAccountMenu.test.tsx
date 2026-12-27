import { MantineProvider } from "@mantine/core";
import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Account } from "../api/client";
import { RegisterAccountMenu } from "./RegisterAccountMenu";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string, o?: { n: number }) => (o ? `${k} ${o.n}` : k),
  }),
}));

const acc = (id: number, name: string, closed = false) => ({ id, name, closed }) as Account;
const OPEN = [acc(1, "Checking"), acc(2, "Savings")];
const MIXED = [acc(1, "Checking"), acc(3, "Old card", true), acc(2, "Savings")];

function open(accounts: Account[], accountId = "1", onPick = vi.fn()) {
  const view = render(
    <MantineProvider env="test">
      <RegisterAccountMenu
        accounts={accounts}
        accountId={accountId}
        onPick={onPick}
        phone={false}
      />
    </MantineProvider>,
  );
  fireEvent.click(screen.getByRole("button"));
  return { ...view, onPick };
}
const names = () => screen.getAllByRole("menuitem").map((i) => i.textContent);
const toggle = () => screen.getByRole("menuitemcheckbox", { name: /showClosed/ });

beforeEach(() => localStorage.clear());

describe("RegisterAccountMenu", () => {
  it("leaves closed accounts out at first, and says how many there are", () => {
    open(MIXED);
    expect(names()).toEqual(["Checking", "Savings"]);
    expect(toggle()).toHaveTextContent("transactions.showClosed 1");
    expect(toggle()).toHaveAttribute("aria-checked", "false");
  });

  it("shows them in their place and marked, without closing the menu", () => {
    open(MIXED);
    fireEvent.click(toggle());
    expect(names()).toEqual(["Checking", "Old card accounts.closedLower", "Savings"]);
    expect(toggle()).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle());
    expect(names()).toEqual(["Checking", "Savings"]);
  });

  it("remembers the choice in this browser", () => {
    const first = open(MIXED);
    fireEvent.click(toggle());
    first.unmount();
    open(MIXED);
    expect(names()).toHaveLength(3);
  });

  it("keeps the account being viewed in the list when it is closed", () => {
    open([...MIXED, acc(4, "Old loan", true)], "3");
    expect(names()).toEqual(["Checking", "Old card accounts.closedLower", "Savings"]);
  });

  it("offers no switch when no account is closed", () => {
    open(OPEN);
    expect(names()).toEqual(["Checking", "Savings"]);
    expect(screen.queryByRole("menuitemcheckbox")).toBeNull();
  });

  it("opens the account picked", () => {
    const { onPick } = open(OPEN);
    fireEvent.click(screen.getByRole("menuitem", { name: "Savings" }));
    expect(onPick).toHaveBeenCalledWith("2");
  });

  it("has nothing to open with a single account", () => {
    render(
      <MantineProvider env="test">
        <RegisterAccountMenu accounts={[OPEN[0]]} accountId="1" onPick={() => {}} phone={false} />
      </MantineProvider>,
    );
    expect(screen.getByRole("button")).toBeDisabled();
  });

  describe("typing", () => {
    const LIST = [
      acc(1, "Checking"),
      acc(2, "Travel Card"),
      acc(3, "Travel Fund"),
      acc(4, "Old travel", true),
    ];
    const type = (keys: string) => {
      for (const key of keys) fireEvent.keyDown(document.activeElement!, { key });
    };
    const start = () => {
      open(LIST);
      screen.getByRole("menuitem", { name: "Checking" }).focus();
    };

    it("jumps to the closest account, by any word of its name", () => {
      start();
      type("fun");
      expect(document.activeElement).toHaveTextContent("Travel Fund");
    });

    it("reads a space as part of the name once something is typed", () => {
      start();
      type("travel f");
      expect(document.activeElement).toHaveTextContent("Travel Fund");
    });

    it("does not click the row when a typed space is let go, only one pressed on its own", () => {
      start();
      // fireEvent answers false when the event's default action was prevented.
      type(" ");
      expect(fireEvent.keyUp(document.activeElement!, { key: " " })).toBe(true);
      type("travel ");
      expect(fireEvent.keyUp(document.activeElement!, { key: " " })).toBe(false);
    });

    it("reads capitals: Shift does not start over", () => {
      start();
      type("travel ");
      fireEvent.keyDown(document.activeElement!, { key: "Shift" });
      // Started over, a C alone would be Checking.
      type("C");
      expect(document.activeElement).toHaveTextContent("Travel Card");
    });

    it("ends with an arrow key, so Space then picks the row moved to", () => {
      start();
      type("travel");
      fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
      expect(document.activeElement).toHaveTextContent("Travel Fund");
      type(" ");
      expect(document.activeElement).toHaveTextContent("Travel Fund");
      expect(fireEvent.keyUp(document.activeElement!, { key: " " })).toBe(true);
    });

    it("takes a letter back with Backspace", () => {
      start();
      type("travel fx");
      fireEvent.keyDown(document.activeElement!, { key: "Backspace" });
      fireEvent.keyDown(document.activeElement!, { key: "Backspace" });
      type("c");
      expect(document.activeElement).toHaveTextContent("Travel Card");
    });

    it("stays put when nothing matches, and never lands on the switch", () => {
      start();
      type("tra");
      type("zz");
      expect(document.activeElement).toHaveTextContent("Travel Card");
    });

    it("starts over after a pause", () => {
      start();
      const typeAt = (keys: string, at: number) => {
        for (const key of keys) {
          const event = createEvent.keyDown(document.activeElement!, { key });
          Object.defineProperty(event, "timeStamp", { value: at });
          fireEvent(document.activeElement!, event);
        }
      };
      typeAt("fund", 5000);
      expect(document.activeElement).toHaveTextContent("Travel Fund");
      typeAt("ch", 6500);
      expect(document.activeElement).toHaveTextContent("Checking");
    });

    it("keeps the page's own shortcuts out of it", () => {
      const page = vi.fn();
      document.documentElement.addEventListener("keydown", page);
      start();
      type("n");
      expect(page).not.toHaveBeenCalled();
      fireEvent.keyDown(document.activeElement!, { key: "k", ctrlKey: true });
      expect(page).toHaveBeenCalledOnce();
      document.documentElement.removeEventListener("keydown", page);
    });
  });
});
