import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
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
});
