import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { createGoalRepeat } from "../../api/client";
import { i18nReady } from "../../i18n";
import { occurrence, repeatDates, type GoalLine } from "./goalList";
import { MoneySheet } from "./MoneySheet";

vi.mock(import("../../api/client"), async (original) => ({
  ...(await original()),
  createGoalRepeat: vi.fn(() => Promise.resolve({} as never)),
  listGoalRepeats: vi.fn(() => Promise.resolve([])),
}));

// The parser follows the signed-in user's preferences.
vi.mock("../../useAmountParser", () => ({
  useAmountParser: () => (v: string) => Math.round(Number(v) * 100),
}));

vi.mock("../../dates", async (original) => ({
  ...(await original<typeof import("../../dates")>()),
  useDateFormat: () => (d: string) => d,
}));

beforeAll(async () => {
  await i18nReady;
});

const goal = {
  id: 3,
  name: "Japan",
  targetAmount: 400000,
  saved: 120000,
  left: 280000,
  need: 35000,
  reached: false,
  targetDate: null,
} as GoalLine;

function open(props: Partial<ComponentProps<typeof MoneySheet>> = {}) {
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient()}>
        <MoneySheet
          opened
          onClose={() => {}}
          walletId={1}
          goal={goal}
          direction="in"
          fmt={{ symbol: "€", fracDigits: 2, decimalChar: ".", groupChar: "," } as never}
          money={(m) => String(m / 100)}
          today="2027-01-31"
          onSaved={() => {}}
          {...props}
        />
      </QueryClientProvider>
    </MantineProvider>,
  );
}

describe("a scheduled put-in", () => {
  it("counts the put-ins to the target and sends the repeat", async () => {
    open();
    fireEvent.click(screen.getByRole("checkbox", { name: "Repeat" }));
    expect((await screen.findByText(/With 8 put-ins/)).textContent).toContain("Next: ");
    fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
    await vi.waitFor(() =>
      expect(createGoalRepeat).toHaveBeenCalledWith(1, 3, {
        date: "2027-01-31",
        amount: 35000,
        note: "",
        unit: "month",
        everyN: 1,
        untilReached: true,
        endDate: null,
      }),
    );
  });

  it("previews an edit from the repeat's first date, as the server counts it", () => {
    const kept = { startDate: "2027-01-31", done: 1, unit: "month" as const, everyN: 1 };
    const next = ["2027-02-28", "2027-03-31"];
    expect(repeatDates("2027-02-28", "month", 1, 2, kept)).toEqual(next);
    expect(repeatDates("2027-01-31", "month", 1, 2, kept)).toEqual(next);
    expect(repeatDates("2027-02-15", "month", 1, 2, kept)).toEqual(["2027-02-15", "2027-03-15"]);
  });

  it("saves once when Enter comes again while saving", async () => {
    vi.mocked(createGoalRepeat).mockClear();
    vi.mocked(createGoalRepeat).mockReturnValue(new Promise(() => {}));
    open();
    fireEvent.click(screen.getByRole("checkbox", { name: "Repeat" }));
    const amount = screen.getByLabelText("Amount");
    fireEvent.keyDown(amount, { key: "Enter" });
    await vi.waitFor(() =>
      expect(screen.getByRole("button", { name: "Schedule" })).toHaveAttribute("data-loading"),
    );
    fireEvent.keyDown(amount, { key: "Enter" });
    await new Promise((r) => setTimeout(r, 20));
    expect(createGoalRepeat).toHaveBeenCalledTimes(1);
  });

  it("says how many are added at once, apart from the dates to come", async () => {
    open();
    fireEvent.click(screen.getByRole("checkbox", { name: "Repeat" }));
    const past = new Date();
    past.setUTCDate(1);
    past.setUTCMonth(past.getUTCMonth() - 1);
    fireEvent.change(screen.getByLabelText("Date"), {
      target: { value: past.toISOString().slice(0, 10) },
    });
    screen.getByText("2 put-ins are added at once.");
    expect((await screen.findByText(/With 8 put-ins/)).textContent).toContain("once.Then: ");
  });

  it("says what is wrong with the cadence and the end date", () => {
    open();
    fireEvent.click(screen.getByRole("checkbox", { name: "Repeat" }));
    fireEvent.change(screen.getByLabelText("Every"), { target: { value: "" } });
    screen.getByText("From 1 to 1000.");
    fireEvent.click(screen.getByRole("combobox", { name: "Until" }));
    fireEvent.click(screen.getByRole("option", { name: "A date", hidden: true }));
    expect(screen.queryByText("Choose an end date.")).toBeNull();
    fireEvent.blur(screen.getByLabelText("End date"));
    screen.getByText("Choose an end date.");
    fireEvent.change(screen.getByLabelText("End date"), { target: { value: "2000-01-01" } });
    screen.getByText("The end date is before the first date.");
    expect(screen.queryByText(/put-ins you reach/)).toBeNull();
    expect(screen.getByRole("button", { name: "Schedule" })).toBeDisabled();
  });

  it("keeps a typed 0, and says how much a capped take-out takes", async () => {
    open({ direction: "out" });
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "5000" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Repeat" }));
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2000-01-01" } });
    expect(
      await screen.findByText(/1 take-out is made at once: 1200, all there is\./),
    ).toBeTruthy();
    const every = screen.getByLabelText<HTMLInputElement>("Every");
    fireEvent.change(every, { target: { value: "0" } });
    fireEvent.blur(every);
    expect(every.value).toBe("0");
    screen.getByText("From 1 to 1000.");
  });

  it("edits without the Repeat box, and keeps Until across a change of direction", () => {
    open({
      repeat: {
        id: 1,
        goalId: 3,
        amount: 35000,
        note: "",
        unit: "month",
        everyN: 1,
        startDate: "2099-01-01",
        done: 0,
        nextDate: "2099-01-01",
        untilReached: true,
        endDate: null,
      },
    });
    screen.getByText("Edit schedule");
    screen.getByLabelText("Next date");
    expect(screen.queryByRole("checkbox", { name: "Repeat" })).toBeNull();
    const until = () => screen.getByRole<HTMLInputElement>("combobox", { name: "Until" }).value;
    expect(until()).toBe("Goal reached");
    fireEvent.click(screen.getByRole("radio", { name: "Take out" }));
    expect(until()).toBe("Always");
    fireEvent.click(screen.getByRole("radio", { name: "Put in" }));
    expect(until()).toBe("Goal reached");
  });

  it("keeps the day of the month past a short one", () => {
    expect([1, 2].map((n) => occurrence("2027-01-31", "month", 1, n))).toEqual([
      "2027-02-28",
      "2027-03-31",
    ]);
    expect(occurrence("2027-01-31", "week", 2, 1)).toBe("2027-02-14");
    expect(occurrence("2028-02-29", "year", 1, 1)).toBe("2029-02-28");
    // Past the year 9999 the dates stop, as on the server.
    expect(repeatDates("2027-01-01", "year", 1000, 1003)).toHaveLength(8);
  });
});
