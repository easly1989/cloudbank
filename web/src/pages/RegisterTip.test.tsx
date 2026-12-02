import { MantineProvider } from "@mantine/core";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MoneyFormat } from "../money";
import { tipPrefs, useRegisterTip, type TipKind } from "./RegisterTip";

// The register's hover tip (#878): the text a cell cuts off, after the wait,
// and nothing for a cell that is read whole.

function Ledger({ kind }: { kind: TipKind }) {
  const ref = useRef<HTMLDivElement>(null);
  const tip = useRegisterTip({
    ledgerRef: ref,
    rows: [],
    cursorId: null,
    prefs: { kind, delay: 100, keys: true },
    fmt: {} as MoneyFormat,
    who: () => undefined,
  });
  return (
    <div ref={ref} {...tip.handlers}>
      <span data-tip="Memo" data-testid="long">
        Weekly shop, detergent and a birthday present for Giulia
      </span>
      <span data-tip="Memo" data-testid="short">
        Bread
      </span>
      {tip.node}
    </div>
  );
}

const original = window.matchMedia;

beforeEach(() => {
  vi.useFakeTimers();
  // A mouse, which the tip needs: a touch screen gets none.
  window.matchMedia = ((query: string) => ({
    ...original(query),
    matches: query === "(hover: hover)",
  })) as typeof window.matchMedia;
});

afterEach(() => {
  vi.useRealTimers();
  window.matchMedia = original;
});

function cut(el: HTMLElement) {
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: 400 });
  Object.defineProperty(el, "clientWidth", { configurable: true, value: 120 });
}

function rest(el: HTMLElement) {
  fireEvent.mouseOver(el);
  act(() => vi.advanceTimersByTime(100));
}

describe("register tip", () => {
  it("shows a cut text whole, after the wait", () => {
    render(
      <MantineProvider>
        <Ledger kind="text" />
      </MantineProvider>,
    );
    const long = screen.getByTestId("long");
    cut(long);
    fireEvent.mouseOver(long);
    act(() => vi.advanceTimersByTime(50));
    expect(screen.queryByRole("tooltip")).toBeNull();
    act(() => vi.advanceTimersByTime(50));
    const tip = screen.getByRole("tooltip");
    expect(tip.textContent).toContain("Memo");
    expect(tip.textContent).toContain("a birthday present for Giulia");
    expect(long.getAttribute("aria-describedby")).toBe(tip.id);

    // Leaving the ledger takes it away.
    fireEvent.mouseLeave(long.parentElement!);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("shows nothing for a text read whole, or when turned off", () => {
    const { unmount } = render(
      <MantineProvider>
        <Ledger kind="text" />
      </MantineProvider>,
    );
    rest(screen.getByTestId("short"));
    expect(screen.queryByRole("tooltip")).toBeNull();
    unmount();

    render(
      <MantineProvider>
        <Ledger kind="none" />
      </MantineProvider>,
    );
    const long = screen.getByTestId("long");
    cut(long);
    rest(long);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("starts from the full text, half a second, and the keys on", () => {
    expect(tipPrefs(undefined)).toEqual({ kind: "text", delay: 500, keys: true });
    expect(tipPrefs({ registerTip: "row", registerTipDelay: 900, registerTipKeys: false })).toEqual(
      { kind: "row", delay: 900, keys: false },
    );
  });
});
