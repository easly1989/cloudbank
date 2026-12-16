import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { EntryKindSwitch, TransferAccounts } from "./TransferControls";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

const options = [
  { value: "1", label: "Current" },
  { value: "2", label: "Savings" },
];

describe("TransferAccounts", () => {
  it("swaps the two accounts from the button between them", () => {
    const onSwap = vi.fn();
    render(
      <MantineProvider>
        <TransferAccounts
          options={options}
          fromId="1"
          toId="2"
          onFrom={() => {}}
          onTo={() => {}}
          onSwap={onSwap}
        />
      </MantineProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "transfers.swap" }));
    expect(onSwap).toHaveBeenCalledOnce();
  });

  it("says why the pair cannot be saved, and locks an existing transfer", () => {
    render(
      <MantineProvider>
        <TransferAccounts
          options={options}
          fromId="1"
          toId="1"
          onFrom={() => {}}
          onTo={() => {}}
          onSwap={() => {}}
          locked
          error="same account"
        />
      </MantineProvider>,
    );
    expect(screen.getByRole("alert").textContent).toBe("same account");
    expect(screen.getByRole("button", { name: "transfers.swap" })).toHaveProperty("disabled", true);
  });
});

describe("EntryKindSwitch", () => {
  it("picks a kind, and leaves out the ones an existing entry cannot become", () => {
    const onChange = vi.fn();
    render(
      <MantineProvider>
        <EntryKindSwitch value="expense" onChange={onChange} disabled={["transfer"]} />
      </MantineProvider>,
    );
    const income = screen.getByLabelText("transactions.type.income");
    fireEvent.click(income);
    expect(onChange).toHaveBeenCalledWith("income");
    expect(screen.getByLabelText("transfers.transfer")).toHaveProperty("disabled", true);
  });
});
