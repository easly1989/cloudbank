import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { i18nReady } from "../../i18n";
import { AutoField } from "./AutoField";

beforeAll(async () => {
  await i18nReady;
});

function field(props: { optional?: boolean; value: string }) {
  const onSave = vi.fn(() => Promise.resolve());
  render(
    <MantineProvider>
      <AutoField
        kind="number"
        decimal
        min={0}
        max={2}
        label="Temperature"
        onSave={onSave}
        {...props}
      />
    </MantineProvider>,
  );
  const input = screen.getByLabelText("Temperature");
  const type = (v: string) => {
    fireEvent.change(input, { target: { value: v } });
    fireEvent.blur(input);
  };
  return { onSave, type };
}

describe("AutoField number", () => {
  it("sends an emptied optional number, and a decimal one", async () => {
    const { onSave, type } = field({ optional: true, value: "0" });
    type("");
    await vi.waitFor(() => expect(onSave).toHaveBeenCalledWith(""));
    type("0.7");
    await vi.waitFor(() => expect(onSave).toHaveBeenLastCalledWith("0.7"));
  });

  it("does not send an emptied number that is not optional", () => {
    const { onSave, type } = field({ value: "1" });
    type("");
    expect(onSave).not.toHaveBeenCalled();
  });
});
