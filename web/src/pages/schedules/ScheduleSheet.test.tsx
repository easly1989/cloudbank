import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, expect, it, vi } from "vitest";

import { createTemplate, updateTemplate, type Schedule } from "../../api/client";
import { i18nReady } from "../../i18n";
import { ScheduleSheet } from "./ScheduleSheet";

vi.mock(import("../../api/client"), async (original) => ({
  ...(await original()),
  createSchedule: vi.fn(() => Promise.resolve({} as never)),
  createTemplate: vi.fn(() =>
    Promise.resolve({ id: 9, name: "Pension fund", amount: -15000, tags: [] } as never),
  ),
  updateSchedule: vi.fn(() => Promise.resolve({} as never)),
  updateTemplate: vi.fn(() =>
    Promise.resolve({ id: 4, name: "Pension fund", amount: -15000, tags: [] } as never),
  ),
  listAccounts: vi.fn(() =>
    Promise.resolve([
      { id: 1, name: "Checking", currencyId: 1, currencyFracDigits: 2, currencyDecimalChar: "." },
      { id: 2, name: "Pension", currencyId: 1, currencyFracDigits: 2, currencyDecimalChar: "." },
      { id: 3, name: "Tunis", currencyId: 2, currencyFracDigits: 3, currencyDecimalChar: "." },
    ] as never),
  ),
  listCategories: vi.fn(() => Promise.resolve([])),
  listPayees: vi.fn(() => Promise.resolve([{ id: 6, name: "Market" }] as never)),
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
      {
        id: 5,
        name: "Groceries",
        accountId: 1,
        payeeId: 6,
        amount: -4000,
        paymentMode: 0,
        status: 0,
        info: "",
        memo: "",
        tags: [],
        isSplit: true,
        isTransfer: false,
        splits: [
          { categoryId: 1, amount: -3000, memo: "" },
          { categoryId: 2, amount: -1000, memo: "" },
        ],
      },
    ] as never),
  ),
}));

vi.mock("../../useAmountParser", () => ({
  useAmountParser: () => (v: string, digits: number) => Math.round(Number(v) * 10 ** digits),
}));

beforeAll(async () => {
  Element.prototype.scrollIntoView = () => {}; // jsdom has none
  await i18nReady;
});

const sheet = (editing: Schedule | null, amount?: number) => {
  const client = new QueryClient();
  const ui = (e: Schedule | null) => (
    <MantineProvider>
      <QueryClientProvider client={client}>
        <ScheduleSheet
          opened
          onClose={() => {}}
          walletId={1}
          editing={e}
          amount={amount}
          onSaved={() => {}}
          onDelete={() => {}}
        />
      </QueryClientProvider>
    </MantineProvider>
  );
  const { rerender } = render(ui(editing));
  return (e: Schedule | null) => rerender(ui(e));
};

const schedule = (id: number, templateId: number) =>
  ({ id, templateId, unit: "month", everyN: 1, nextDue: "2027-01-27", autoPost: true }) as Schedule;

it("keeps the tags and the info of the template it is filled in from (#1048)", async () => {
  sheet(null);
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

it("saves an edited schedule with the tags and info it had, and never another one's", async () => {
  const show = sheet(schedule(1, 4));
  const save = await screen.findByRole("button", { name: "Save" });
  await vi.waitFor(() => expect(save).toBeEnabled());

  // One whose template has not arrived: the fields are still the first one's.
  show(schedule(2, 77));
  expect(save).toBeDisabled();

  show(schedule(1, 4));
  await vi.waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
  await vi.waitFor(() =>
    expect(updateTemplate).toHaveBeenCalledWith(
      1,
      4,
      expect.objectContaining({ info: "ref 7", tags: ["salary"], status: 0 }),
    ),
  );
});

it("keeps the amount and the direction of a split, whose lines are not edited here", async () => {
  // The AI has seen a higher price.
  sheet(schedule(3, 5), 4500);
  await vi.waitFor(() => expect(screen.getByLabelText("Amount")).toHaveValue("40.00"));
  expect(screen.getByRole("radio", { name: "Expense" })).toBeEnabled();
  for (const name of ["Income", "Transfer"])
    expect(screen.getByRole("radio", { name })).toBeDisabled();

  // An account whose currency has three decimals.
  fireEvent.click(screen.getByLabelText("Account", { selector: "input" }));
  fireEvent.click(await screen.findByText("Tunis"));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() =>
    expect(updateTemplate).toHaveBeenLastCalledWith(
      1,
      5,
      expect.objectContaining({ accountId: 3, amount: -4000 }),
    ),
  );
});
