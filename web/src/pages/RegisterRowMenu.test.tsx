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
