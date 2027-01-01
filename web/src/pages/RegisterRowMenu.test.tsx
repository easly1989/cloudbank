import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, expect, it, vi } from "vitest";

import type { RegisterRow } from "../api/client";
import { i18nReady } from "../i18n";
import { RegisterRowMenu } from "./RegisterRowMenu";

const show = (row: Partial<RegisterRow>, offered = true) => {
  const onOtherSide = vi.fn();
  const r = { id: 1, status: 0, ...row } as RegisterRow;
  render(
    <MantineProvider>
      <RegisterRowMenu
        menu={{ x: 0, y: 0, row: r }}
        onClose={() => {}}
        selected={new Set()}
        onEdit={() => {}}
        onDuplicate={() => {}}
        onOtherSide={offered ? onOtherSide : undefined}
        onDelete={() => {}}
        onToggleStatus={() => {}}
        onSaveTemplate={() => {}}
        onMove={() => {}}
      />
    </MantineProvider>,
  );
  return { onOtherSide, r };
};

beforeAll(async () => {
  await i18nReady;
});

it("offers the other side of a transfer", async () => {
  const { onOtherSide, r } = show({ transferId: 7 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Go to other side" }));
  expect(onOtherSide).toHaveBeenCalledWith(r);
});

it("does not offer it on any other row", async () => {
  show({});
  await screen.findByRole("menuitem", { name: "Edit" });
  expect(screen.queryByRole("menuitem", { name: "Go to other side" })).toBeNull();
});

it("does not offer it where the page has none, as while reconciling", async () => {
  show({ transferId: 7 }, false);
  await screen.findByRole("menuitem", { name: "Edit" });
  expect(screen.queryByRole("menuitem", { name: "Go to other side" })).toBeNull();
});

const row = { id: 7, status: 0, payeeName: "Shop" } as RegisterRow;
function open(selected: number[]) {
  const move = vi.fn();
  render(
    <MantineProvider env="test">
      <RegisterRowMenu
        menu={{ x: 0, y: 0, row }}
        onClose={() => {}}
        selected={new Set(selected)}
        onEdit={() => {}}
        onDuplicate={() => {}}
        onDelete={() => {}}
        onToggleStatus={() => {}}
        onSaveTemplate={() => {}}
        onMove={move}
        onBulkEdit={() => {}}
      />
    </MantineProvider>,
  );
  return move;
}
const items = () => screen.queryAllByRole("menuitem", { name: "Move to account…" });

it.each([[[]], [[7]]])("moves the row it is about, with %j picked", (picked) => {
  const move = open(picked);
  expect(items()).toHaveLength(1);
  fireEvent.click(items()[0]);
  expect(move).toHaveBeenCalledWith(row);
});

it("does not offer to move while several rows are picked", () => {
  open([7, 8]);
  expect(screen.getByRole("menuitem", { name: "Duplicate" })).toBeInTheDocument();
  expect(items()).toHaveLength(0);
});
