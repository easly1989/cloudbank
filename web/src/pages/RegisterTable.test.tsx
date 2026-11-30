import { MantineProvider } from "@mantine/core";
import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import i18n from "../i18n";
import { PlaceholderRow } from "./RegisterTable";

describe("PlaceholderRow", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });

  it("is busy, says so, takes the row's slot and offers nothing to press", () => {
    const { container } = render(
      <MantineProvider>
        <PlaceholderRow
          top={450}
          height={59}
          columns={4}
          gridTemplate="32px 1fr 1fr 1fr 1fr 64px"
        />
      </MantineProvider>,
    );
    const slot = container.querySelector<HTMLElement>("[aria-busy=true]")!;
    expect(slot).not.toBeNull();
    expect(slot.style.transform).toBe("translateY(450px)");
    expect(slot.style.height).toBe("59px");
    expect(screen.getByText("Loading this transaction…")).toBeInTheDocument();
    expect(slot.querySelectorAll("button, input, a")).toHaveLength(0);
  });
});
