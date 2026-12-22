import { MantineProvider } from "@mantine/core";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  deleteKeptBackup,
  getKeptBackups,
  setKeptSchedule,
  type KeptBackups,
} from "../../api/client";
import { ConfirmProvider } from "../../components/confirm";
import { i18nReady } from "../../i18n";
import { makeQueryClient } from "../../queryClient";
import { MaintenanceSection } from "./MaintenancePage";

const who = vi.hoisted(() => ({ isAdmin: false, role: "owner" }));

vi.mock("../../api/client", async (orig) => ({
  ...(await orig<typeof import("../../api/client")>()),
  getKeptBackups: vi.fn(),
  setKeptSchedule: vi.fn(),
  deleteKeptBackup: vi.fn(),
  // The integrity check's row reads the account names and the categories.
  getDashboard: async () => ({ accounts: [] }),
  listCategories: async () => [],
}));
vi.mock("../../auth/AuthProvider", () => ({
  useAuth: () => ({ user: { isAdmin: who.isAdmin } }),
  useAuthConfig: () => ({ data: undefined }),
}));
vi.mock("../../wallet/WalletProvider", () => {
  const setCurrentWalletId = () => {};
  return {
    useWallet: () => {
      const currentWallet = { id: 3, title: "Casa", role: who.role };
      return { wallets: [currentWallet], currentWallet, setCurrentWalletId };
    },
  };
});

const file = {
  name: "wallet-3-20260928-101500.json",
  size: 2048,
  createdAt: "2026-09-28T10:15:00Z",
};

const kept = (
  schedule: Partial<KeptBackups["schedule"]> = {},
  files: KeptBackups["files"] = [],
): KeptBackups => ({
  schedule: {
    frequency: "daily",
    keep: 7,
    lastRunAt: "",
    lastError: "",
    enabled: true,
    ...schedule,
  },
  files,
});

function show() {
  // The app's own client: its default sends a failed load to the page's error.
  const qc = makeQueryClient();
  const defaults = qc.getDefaultOptions();
  qc.setDefaultOptions({ ...defaults, queries: { ...defaults.queries, retry: false } });
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ConfirmProvider>
            <MaintenanceSection />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </MantineProvider>,
  );
}

const open = (row: string) => fireEvent.click(screen.getByRole("button", { name: row }));

beforeAll(async () => {
  // jsdom has none, and Mantine's Select calls it.
  Element.prototype.scrollIntoView = () => {};
  await i18nReady;
});

beforeEach(() => {
  vi.clearAllMocks();
  who.isAdmin = false;
  who.role = "owner";
  vi.mocked(getKeptBackups).mockResolvedValue(kept());
});

describe("MaintenanceSection", () => {
  it("says a list that does not load failed, not that there are no backups", async () => {
    vi.mocked(getKeptBackups).mockRejectedValue(new ApiError(500, "boom", "internal"));
    show();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText("No backups kept yet.")).not.toBeInTheDocument();
  });

  it("says there are none once the empty list is in", async () => {
    show();
    await screen.findByText("0 kept");
    open("Backups kept");
    expect(screen.getByText("No backups kept yet.")).toBeInTheDocument();
  });

  it.each([
    { name: "administrator and owner", isAdmin: true, role: "owner", db: true, wallet: true },
    { name: "owner", isAdmin: false, role: "owner", db: false, wallet: true },
    { name: "member", isAdmin: false, role: "member", db: false, wallet: false },
  ])("shows a $name their schedules only", async ({ isAdmin, role, db, wallet }) => {
    who.isAdmin = isAdmin;
    who.role = role;
    show();
    expect(await screen.findByText("This wallet")).toBeInTheDocument();
    expect(!!screen.queryByText("Scheduled database backups")).toBe(db);
    expect(!!screen.queryByText("Integrity check of every wallet")).toBe(db);
    expect(!!screen.queryByText("Scheduled wallet backups")).toBe(wallet);
    const asked = vi.mocked(getKeptBackups).mock.calls.map(([id]) => id);
    expect(asked).toEqual([...(db ? [null] : []), ...(wallet ? [3] : [])]);
  });

  it("deletes a backup only after a yes", async () => {
    vi.mocked(getKeptBackups).mockResolvedValue(kept({}, [file]));
    vi.mocked(deleteKeptBackup).mockResolvedValue(undefined);
    show();
    await screen.findByText("1 kept");
    open("Backups kept");
    open(`Delete ${file.name}`);
    fireEvent.click(await screen.findByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(deleteKeptBackup).not.toHaveBeenCalled();

    open(`Delete ${file.name}`);
    fireEvent.click(await screen.findByRole("button", { name: "Delete backup" }));
    await waitFor(() => expect(deleteKeptBackup).toHaveBeenCalledWith(3, file.name));
  });

  it("says why the last run failed, in words", async () => {
    vi.mocked(getKeptBackups).mockResolvedValue(
      kept({ lastRunAt: "2026-09-28T10:15:00Z", lastError: "disk_full" }),
    );
    show();
    expect(await screen.findByText("Last backup failed")).toBeInTheDocument();
    open("Scheduled wallet backups");
    expect(screen.getByText(/did not finish\. The disk is full\.$/)).toBeInTheDocument();
  });

  it("shows a schedule that is off as off, whatever its last run did", async () => {
    vi.mocked(getKeptBackups).mockResolvedValue(
      kept({ frequency: "off", lastRunAt: "2026-09-28T10:15:00Z", lastError: "failed" }),
    );
    show();
    expect(await screen.findByText("Off")).toBeInTheDocument();
    expect(screen.queryByText("Last backup failed")).not.toBeInTheDocument();
  });

  it("says the server runs no schedule, and offers none", async () => {
    vi.mocked(getKeptBackups).mockResolvedValue(kept({ enabled: false }));
    show();
    await screen.findByText("Off");
    open("Scheduled wallet backups");
    expect(
      screen.getByText("Scheduled backups are turned off on this server."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/first copy/)).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "How often" })).toBeDisabled();
  });

  it("holds both controls while a save is out", async () => {
    let answer!: (res: KeptBackups) => void;
    vi.mocked(setKeptSchedule).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    show();
    await screen.findByText("Daily");
    open("Scheduled wallet backups");
    const often = screen.getByRole("combobox", { name: "How often" });
    const copies = screen.getByLabelText("Copies to keep");
    fireEvent.change(copies, { target: { value: "3" } });
    fireEvent.blur(copies);
    await waitFor(() => expect(often).toBeDisabled());
    expect(copies).toBeDisabled();
    answer(kept({ keep: 3 }));
    await waitFor(() => expect(often).toBeEnabled());
    fireEvent.click(often);
    fireEvent.click(await screen.findByRole("option", { name: "Weekly" }));
    await waitFor(() => expect(setKeptSchedule).toHaveBeenLastCalledWith(3, "weekly", 3));
  });
});
