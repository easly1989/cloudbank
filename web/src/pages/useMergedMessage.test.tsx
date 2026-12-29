import { MantineProvider } from "@mantine/core";
import { Notifications } from "@mantine/notifications";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, expect, it, vi } from "vitest";

import { undoTransactionMerge } from "../api/client";
import { i18nReady } from "../i18n";
import { useMergedMessage } from "./useMergedMessage";

vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  undoTransactionMerge: vi.fn(() => Promise.resolve()),
}));
beforeAll(async () => {
  await i18nReady;
});

it("undoes the merge in its own wallet, though the reader has gone to another", async () => {
  let show: (token: string, kept: string) => void = () => {};
  const Page = ({ wallet, onUndone }: { wallet: number; onUndone: () => void }) => {
    show = useMergedMessage(wallet, onUndone);
    return null;
  };
  const client = new QueryClient();
  const page = (wallet: number, onUndone: () => void) => (
    <MantineProvider>
      <Notifications />
      <QueryClientProvider client={client}>
        <Page wallet={wallet} onUndone={onUndone} />
      </QueryClientProvider>
    </MantineProvider>
  );
  const [first, second] = [vi.fn(), vi.fn()];
  const { rerender } = render(page(1, first));
  act(() => show("t", "a row"));
  rerender(page(2, second));
  fireEvent.click(await screen.findByRole("button", { name: "Undo merge" }));
  await waitFor(() => expect(first).toHaveBeenCalledTimes(1));
  expect(undoTransactionMerge).toHaveBeenCalledWith(1, "t");
  expect(second).not.toHaveBeenCalled();
});
