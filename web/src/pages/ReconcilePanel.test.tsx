import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { Account } from "../api/client";
import { ConfirmProvider } from "../components/confirm";
import i18n from "../i18n";
import { ReconcilePanel } from "./TransactionsPage";

vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ user: null }) }));

const fmt = {
  fracDigits: 2,
  decimalChar: ".",
  groupChar: ",",
  symbol: "€",
  symbolPrefix: false,
};
const account = { currencyFracDigits: 2, currencyDecimalChar: ".", currencyCode: "EUR" } as Account;

// Cleared balance 100.00 and two ticked rows.
function setup(statement: string) {
  const onFinish = vi.fn();
  const onCancel = vi.fn();
  render(
    <MantineProvider>
      <ConfirmProvider>
        <ReconcilePanel
          account={account}
          count={2}
          showReconciled={false}
          onShowReconciled={() => {}}
          busy={false}
          cleared={10000}
          fmt={fmt}
          onFinish={onFinish}
          onCancel={onCancel}
        />
      </ConfirmProvider>
    </MantineProvider>,
  );
  const input = screen.getByLabelText("Statement balance");
  fireEvent.change(input, { target: { value: statement } });
  fireEvent.click(screen.getByRole("button", { name: "Finish (2)" }));
  return { input, onFinish, onCancel };
}

describe("ReconcilePanel finish", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });

  it.each(["90", "110"])("asks on a difference, statement %s, and can go back", async (typed) => {
    const { input, onFinish, onCancel } = setup(typed);
    const dialog = await screen.findByRole("dialog");
    const difference = typed === "90" ? "-10.00" : "10.00";
    expect(dialog).toHaveTextContent(`Finish with a difference of ${difference}`);
    expect(dialog).toHaveTextContent(`Your statement says ${typed}.00`);
    expect(dialog).toHaveTextContent("The 2 transactions you ticked");
    // Privacy mode blurs the three amounts.
    expect(dialog.querySelectorAll("[data-cb-sensitive]")).toHaveLength(3);

    // One Enter too many goes back.
    const back = screen.getByRole("button", { name: "Go back" });
    await waitFor(() => expect(back).toHaveFocus());
    fireEvent.click(back);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(input).toHaveValue(typed);
    expect(onFinish).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("finishes anyway", async () => {
    const { onFinish } = setup("90");
    fireEvent.click(await screen.findByRole("button", { name: "Finish anyway" }));
    await waitFor(() => expect(onFinish).toHaveBeenCalledOnce());
  });

  it.each(["", "100"])("finishes at once with statement %j", (typed) => {
    const { onFinish } = setup(typed);
    expect(onFinish).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
