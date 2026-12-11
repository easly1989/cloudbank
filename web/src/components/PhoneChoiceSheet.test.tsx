import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PhoneChoiceSheet } from "./PhoneChoiceSheet";

const flows = [
  { value: "all", label: "All" },
  { value: "out", label: "Out" },
  { value: "in", label: "In" },
];

describe("PhoneChoiceSheet", () => {
  it("marks the choice in force, and a pick applies it and closes", () => {
    const onChange = vi.fn();
    const onClose = vi.fn();
    render(
      <MantineProvider>
        <PhoneChoiceSheet
          opened
          onClose={onClose}
          title="Filters"
          options={flows}
          value="all"
          onChange={onChange}
        />
      </MantineProvider>,
    );
    expect(screen.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Out" })).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getByRole("button", { name: "Out" }));
    expect(onChange).toHaveBeenCalledWith("out");
    expect(onClose).toHaveBeenCalled();
  });
});
