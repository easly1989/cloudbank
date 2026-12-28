import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { createRef } from "react";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { RegisterRow } from "../api/client";
import { i18nReady } from "../i18n";
import { RegisterPhoneList } from "./RegisterPhoneList";
import { RegisterTable } from "./RegisterTable";

// Arriving at a row whose page is not loaded: the server says where it is.

vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ user: { preferences: {} } }) }));
// jsdom has no layout: no row is drawn, and scrolling is only written down.
const { scrollToIndex, virtual } = vi.hoisted(() => {
  const scrollToIndex = vi.fn();
  const instance = {
    range: null,
    getVirtualItems: () => [],
    getVirtualItemForOffset: () => undefined,
    getTotalSize: () => 0,
    measure: () => {},
    measureElement: () => {},
    resizeItem: () => {},
    scrollToIndex,
    scrollToOffset: () => {},
  };
  return { scrollToIndex, virtual: () => instance };
});
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: virtual,
  useWindowVirtualizer: virtual,
}));

const positionOf = vi.fn(() => Promise.resolve(250));
const paged = {
  total: 300,
  index: [0],
  at: new Map([[0, 0]]),
  marks: new Map(),
  key: "k",
  onRange: () => {},
  everyRow: () => Promise.resolve([]),
  answered: true,
  positionOf,
};
const common = {
  rows: [
    { id: 1, accountId: 1, date: "2026-01-05", amount: -100, status: 0, tags: [] },
  ] as unknown as RegisterRow[],
  paged,
  accounts: [],
  fmt: { fracDigits: 2, decimalChar: ".", groupChar: ",", symbol: "$", symbolPrefix: true },
  selected: new Set<number>(),
  onToggleSelect: () => {},
  onEdit: () => {},
  onDuplicate: () => {},
  onDelete: () => {},
  onToggleStatus: () => {},
  onSaveTemplate: () => {},
  onMove: () => {},
};
const aboveRef = createRef<HTMLDivElement>();
const lists = {
  desktop: (landOnId: number | null) => (
    <RegisterTable
      {...common}
      onToggleAll={() => {}}
      panels={{ filters: false, columns: false }}
      onTogglePanel={() => {}}
      filtersPanel={null}
      landOnId={landOnId}
    />
  ),
  phone: (landOnId: number | null) => (
    <RegisterPhoneList
      {...common}
      grouped
      aboveRef={aboveRef}
      selecting={false}
      showCategory
      showBalance
      landOnId={landOnId}
    />
  ),
};

beforeAll(async () => {
  await i18nReady;
});
beforeEach(() => {
  scrollToIndex.mockClear();
  positionOf.mockClear();
});

it.each(["desktop", "phone"] as const)(
  "scrolls to a row that is not loaded each time it is arrived at: %s",
  async (which) => {
    const client = new QueryClient();
    const page = (landOnId: number | null) => (
      <MantineProvider>
        <QueryClientProvider client={client}>{lists[which](landOnId)}</QueryClientProvider>
      </MantineProvider>
    );
    const { rerender } = render(page(99));
    await act(async () => {});
    expect(positionOf).toHaveBeenCalledTimes(1);
    expect(scrollToIndex).toHaveBeenCalledWith(250, { align: "center" });

    scrollToIndex.mockClear();
    await act(async () => rerender(page(null)));
    await act(async () => rerender(page(99)));
    expect(positionOf).toHaveBeenCalledTimes(2);
    expect(scrollToIndex).toHaveBeenCalledWith(250, { align: "center" });
  },
);
