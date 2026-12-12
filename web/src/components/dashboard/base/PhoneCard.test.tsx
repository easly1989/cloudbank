import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PhoneCard } from "./PhoneCard";

describe("PhoneCard", () => {
  it("with buttons of its own, the name opens the card and no button sits in another", () => {
    const open = vi.fn();
    const use = vi.fn();
    render(
      <MantineProvider>
        <PhoneCard
          onClick={open}
          who="Petrol station"
          amount={-11500}
          figure="-115.00 €"
          actions={
            <button type="button" onClick={use}>
              Use it
            </button>
          }
        >
          Usually Fuel
        </PhoneCard>
      </MantineProvider>,
    );
    const card = screen.getByRole("button", { name: "Petrol station" });
    const action = screen.getByRole("button", { name: "Use it" });
    expect(card).not.toContainElement(action);
    expect(action.parentElement?.closest("button")).toBeNull();
    fireEvent.click(action);
    expect(use).toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(card);
    expect(open).toHaveBeenCalled();
  });

  it("in privacy mode only the name and the amount blur, never the button that opens the card", () => {
    // Privacy mode's blur takes taps away (pointer-events: none) and would
    // keep the cover to the blurred box: it must sit inside the button.
    const { container } = render(
      <MantineProvider>
        <div className="cb-private">
          <PhoneCard
            onClick={vi.fn()}
            who="Petrol station"
            amount={-11500}
            figure="-115.00 €"
            actions={<button type="button">Use it</button>}
          >
            Usually Fuel
          </PhoneCard>
          <PhoneCard
            onClick={vi.fn()}
            who="Fuel"
            plain
            figure="2×"
            actions={<button type="button">▶</button>}
          >
            A rule
          </PhoneCard>
        </div>
      </MantineProvider>,
    );
    for (const name of ["Petrol station", "Fuel"])
      expect(screen.getByRole("button", { name }).closest("[data-cb-sensitive]")).toBeNull();
    const blurred = [...container.querySelectorAll("[data-cb-sensitive]")].map(
      (el) => el.textContent,
    );
    expect(blurred).toEqual(["Petrol station", "-115.00 €"]);
  });

  it("without them, the whole card is one button", () => {
    render(
      <MantineProvider>
        <PhoneCard onClick={vi.fn()} who="Groceries" figure="113.20 €">
          2 transactions
        </PhoneCard>
      </MantineProvider>,
    );
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByRole("button")).toHaveAccessibleName(/Groceries.*113\.20 €.*2 transactions/);
  });
});
