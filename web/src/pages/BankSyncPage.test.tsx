import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import {
  type BankConnection,
  listBankConnections,
  listBankRemoteAccounts,
  setBankConnectionBookedAsCleared,
} from "../api/banksync";
import { ConfirmContext } from "../components/confirmContext";
import { i18nReady } from "../i18n";
import { notifyError } from "../notifyError";
import { BankSyncSettings } from "./BankSyncPage";

vi.mock(import("../api/banksync"), async (original) => ({
  ...(await original()),
  listBankConnections: vi.fn(),
  setBankConnectionBookedAsCleared: vi.fn(),
  listBankRemoteAccounts: vi.fn(() => Promise.resolve([])),
  getEnableBankingConfig: vi.fn(() => Promise.resolve({ configured: false }) as never),
  getPluggyConfig: vi.fn(() => Promise.resolve({ configured: false }) as never),
}));
vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  listAccounts: vi.fn(() => Promise.resolve([])),
}));
vi.mock("../wallet/WalletProvider", () => ({
  useWallet: () => ({ currentWallet: { id: 1 } }),
}));
vi.mock(import("../notifyError"), async (original) => ({
  ...(await original()),
  notifyError: vi.fn(),
}));
vi.mock("../dates", async (original) => ({
  ...(await original<typeof import("../dates")>()),
  useDateFormat: () => (d: string) => d,
}));

beforeAll(async () => {
  await i18nReady;
});

let saved = false;
beforeEach(() => {
  vi.clearAllMocks();
  saved = false;
  vi.mocked(listBankConnections).mockImplementation(() =>
    Promise.resolve([
      { id: 7, provider: "enablebanking", name: "Bank", createdAt: "", bookedAsCleared: saved },
      { id: 8, provider: "simplefin", name: "Other", createdAt: "" },
    ] as BankConnection[]),
  );
});

const show = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MantineProvider>
        <ConfirmContext.Provider value={() => Promise.resolve(true)}>
          <MemoryRouter>
            <BankSyncSettings />
          </MemoryRouter>
        </ConfirmContext.Provider>
      </MantineProvider>
    </QueryClientProvider>,
  );
// Found once: only the Enable Banking connection has it.
const theSwitch = () => screen.findByRole("switch", { name: /^Import as cleared, not reconciled/ });

it("saves the choice to import as cleared", async () => {
  vi.mocked(setBankConnectionBookedAsCleared).mockImplementation((_w, _c, enabled) => {
    saved = enabled;
    return Promise.resolve();
  });
  show();
  const sw = await theSwitch();
  expect(sw).not.toBeChecked();
  fireEvent.click(sw);
  await waitFor(() => expect(sw).toBeChecked());
  expect(setBankConnectionBookedAsCleared).toHaveBeenCalledWith(1, 7, true);
});

it("goes back when the choice is not saved", async () => {
  saved = true;
  vi.mocked(setBankConnectionBookedAsCleared).mockRejectedValue(new Error("down"));
  show();
  const sw = await theSwitch();
  expect(sw).toBeChecked();
  fireEvent.click(sw);
  await waitFor(() => expect(notifyError).toHaveBeenCalled());
  expect(sw).toBeChecked();
});

it("shows the number that tells accounts with the same name apart", async () => {
  const pocket = { name: "Pocket", currency: "EUR", balance: "0.00" };
  vi.mocked(listBankRemoteAccounts).mockImplementation((_w, conn) =>
    Promise.resolve(
      conn === 7
        ? [
            { ...pocket, externalId: "a", number: "DE89370400440532013000" },
            { ...pocket, externalId: "b", number: "•••• 4417" },
            { ...pocket, externalId: "c" },
          ]
        : [],
    ),
  );
  show();
  expect(await screen.findByText("DE89 3704 0044 0532 0130 00")).toBeInTheDocument();
  expect(screen.getByText("•••• 4417")).toBeInTheDocument();
  expect(
    screen.getByRole("combobox", { name: /Pocket DE89 3704 0044 0532 0130 00$/ }),
  ).toBeInTheDocument();
});
