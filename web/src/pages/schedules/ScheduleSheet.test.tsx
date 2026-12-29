import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, expect, it, vi } from "vitest";

import { createTemplate } from "../../api/client";
import { i18nReady } from "../../i18n";
import { ScheduleSheet } from "./ScheduleSheet";

vi.mock(import("../../api/client"), async (original) => ({
  ...(await original()),
  createSchedule: vi.fn(() => Promise.resolve({} as never)),
  createTemplate: vi.fn(() =>
    Promise.resolve({ id: 9, name: "Pension fund", amount: -15000, tags: [] } as never),
  ),
  listAccounts: vi.fn(() =>
    Promise.resolve([
      { id: 1, name: "Checking", currencyId: 1, currencyFracDigits: 2, currencyDecimalChar: "." },
      { id: 2, name: "Pension", currencyId: 1, currencyFracDigits: 2, currencyDecimalChar: "." },
    ] as never),
  ),
  listCategories: vi.fn(() => Promise.resolve([])),
  listPayees: vi.fn(() => Promise.resolve([])),
  listTags: vi.fn(() => Promise.resolve(["pension", "salary"])),
  listTemplates: vi.fn(() =>
    Promise.resolve([
      {
        id: 4,
        name: "Pension fund",
        accountId: 1,
        toAccountId: 2,
        amount: -15000,
        paymentMode: 0,
        status: 0,
        info: "ref 7",
        memo: "monthly",
        tags: ["salary"],
        isSplit: false,
        isTransfer: true,
      },
    ] as never),
  ),
}));

vi.mock("../../useAmountParser", () => ({
  useAmountParser: () => (v: string) => Math.round(Number(v) * 100),
}));

beforeAll(async () => {
  await i18nReady;
});

it("keeps the tags and the info of the template it is filled in from (#1048)", async () => {
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient()}>
        <ScheduleSheet
          opened
          onClose={() => {}}
          walletId={1}
          editing={null}
          onSaved={() => {}}
          onDelete={() => {}}
        />
      </QueryClientProvider>
    </MantineProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "More details" }));
  fireEvent.click(await screen.findByLabelText("Prefill from a saved template"));
  fireEvent.click(await screen.findByText("Pension fund"));

  // The field is there for a transfer too, and what is added goes with the rest.
  const tags = screen.getByLabelText("Tags", { selector: "input" });
  fireEvent.click(tags);
  fireEvent.click(await screen.findByText("pension"));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() =>
    expect(createTemplate).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ isTransfer: true, info: "ref 7", tags: ["salary", "pension"] }),
    ),
  );
});
