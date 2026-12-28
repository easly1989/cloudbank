import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { RegisterRow } from "../api/client";
import i18n from "../i18n";
import { PlaceholderRow, RegisterTable } from "./RegisterTable";

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ user: { preferences: { registerColumns: { status: true } } } }),
}));
// jsdom has no layout, so the real virtualiser draws no row: draw them all.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => {
    const items = Array.from({ length: count }, (_, index) => ({
      index,
      start: index * 45,
      end: (index + 1) * 45,
      size: 45,
    }));
    return {
      getVirtualItems: () => items,
      getVirtualItemForOffset: () => items[0],
      getTotalSize: () => count * 45,
      measure: () => {},
      resizeItem: () => {},
      scrollToIndex: () => {},
      scrollToOffset: () => {},
    };
  },
}));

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

describe("a row's status", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });

  const row = {
    id: 7,
    accountId: 1,
    date: "2026-01-05",
    amount: -100,
    status: 0,
    memo: "Bread",
    runningBalance: 0,
    tags: [],
  } as unknown as RegisterRow;

  function ledger(reconciling: boolean) {
    const calls = { status: vi.fn(), edit: vi.fn() };
    render(
      <MantineProvider>
        <QueryClientProvider client={new QueryClient()}>
          <RegisterTable
            rows={[row]}
            paged={{
              total: 1,
              index: [0],
              at: new Map([[0, 0]]),
              marks: new Map(),
              key: "k",
              onRange: () => {},
              everyRow: () => Promise.resolve([7]),
              answered: true,
              positionOf: () => Promise.resolve(0),
            }}
            accounts={[]}
            fmt={{
              fracDigits: 2,
              decimalChar: ".",
              groupChar: ",",
              symbol: "$",
              symbolPrefix: true,
            }}
            selected={new Set()}
            reconciling={reconciling}
            onToggleSelect={() => {}}
            onToggleAll={() => {}}
            onEdit={calls.edit}
            onDuplicate={() => {}}
            onOtherSide={() => {}}
            onDelete={() => {}}
            onToggleStatus={calls.status}
            onSaveTemplate={() => {}}
            panels={{ filters: false, columns: false }}
            onTogglePanel={() => {}}
            filtersPanel={null}
          />
        </QueryClientProvider>
      </MantineProvider>,
    );
    const badge = screen.getByText(i18n.t("status.0")).closest<HTMLElement>(".mantine-Badge-root")!;
    // The keys act on the row the cursor is on.
    const region = screen.getByRole("region", { name: i18n.t("register.ledger") });
    const press = (key: string, held?: KeyboardEventInit) =>
      fireEvent.keyDown(region, { key, ...held });
    return { badge, press, ...calls };
  }

  it("changes from the badge, C and R outside a reconcile, and a double click opens nothing", () => {
    const { badge, press, status, edit } = ledger(false);
    expect(badge.title).toBe("Click to change status");
    fireEvent.click(badge);
    fireEvent.doubleClick(badge);
    press("ArrowDown");
    press("c");
    press("r");
    expect(status.mock.calls.map((c) => c[1])).toEqual([1, 1, 2]);
    expect(edit).not.toHaveBeenCalled();
  });

  it("leaves C and R to the browser when Ctrl, Cmd or Alt is held", () => {
    const { press, status } = ledger(false);
    press("ArrowDown");
    for (const held of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }])
      for (const key of ["c", "C", "r", "R"]) press(key, held);
    expect(status).not.toHaveBeenCalled();
  });

  it("does not while reconciling: the badge is then part of the row", () => {
    const { badge, press, status, edit } = ledger(true);
    expect(badge.title).toBe("");
    expect(badge.style.cursor).toBe("");
    fireEvent.click(badge);
    press("c");
    press("C");
    press("r");
    press("R");
    fireEvent.doubleClick(badge);
    expect(status).not.toHaveBeenCalled();
    expect(edit).toHaveBeenCalledTimes(1);
    // The click reached the row, which took the cursor: Enter opens it.
    press("Enter");
    expect(edit).toHaveBeenCalledTimes(2);
  });
});
