import { MantineProvider } from "@mantine/core";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeAll, expect, it, vi } from "vitest";

import { SOURCE_URL } from "../../aboutLinks";
import { setupStatusQuery } from "../../bootQueries";
import { i18nReady } from "../../i18n";
import { makeQueryClient } from "../../queryClient";
import { AppSection } from "./AppPage";

vi.mock("../../wallet/WalletProvider", () => ({
  useWallet: () => ({ wallets: [{ id: 1 }, { id: 2 }] }),
}));

beforeAll(() => i18nReady);

function open(app: boolean) {
  const qc = makeQueryClient();
  qc.setQueryData(setupStatusQuery.queryKey, { needsSetup: false, app });
  qc.setQueryData(["version"], { version: "3.22.0" });
  render(
    <QueryClientProvider client={qc}>
      <MantineProvider>
        <MemoryRouter initialEntries={["/settings/app"]}>
          <Routes>
            <Route path="/settings/app" element={<AppSection />} />
            <Route path="/settings/home" element={<p>home</p>} />
          </Routes>
        </MemoryRouter>
      </MantineProvider>
    </QueryClientProvider>,
  );
}

it("says where the accounts are and what the app is, and nothing that is not built", () => {
  open(true);
  expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual([
    "Where the accounts are",
    "About",
  ]);
  for (const text of ["On this phone", "2 wallets", "3.22.0"]) screen.getByText(text);
  screen.getByText(/^AGPL-3.0/);
  expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([SOURCE_URL]);
  expect(screen.queryAllByRole("button")).toEqual([]);
});

it("is not there in a browser", () => {
  open(false);
  screen.getByText("home");
});
