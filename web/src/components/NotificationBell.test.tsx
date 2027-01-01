import { MantineProvider } from "@mantine/core";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { NOTIFICATION_SETTINGS_KEY } from "../api/client";
import { setupStatusQuery } from "../bootQueries";
import { i18nReady } from "../i18n";
import { makeQueryClient } from "../queryClient";
import { NotificationBell } from "./NotificationBell";

const setCurrentWalletId = vi.fn();
vi.mock("../wallet/WalletProvider", () => ({
  useWallet: () => ({ currentWallet: { id: 1 }, setCurrentWalletId }),
}));

beforeAll(() => i18nReady);

const note = (id: number, walletId: number) => ({
  id,
  walletId,
  kind: "bills",
  title: `Bills due ${id}`,
  body: "",
  url: "/schedules",
  createdAt: new Date().toISOString(),
  read: false,
});
let posted: [string, string | undefined][];
let hearing: Set<(e: MessageEvent<string>) => void>;

beforeEach(() => {
  posted = [];
  hearing = new Set();
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posted.push([url, init.body as string | undefined]);
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    const body = url.endsWith("/notifications")
      ? { items: [note(9, 2), note(8, 1)], unread: 2 }
      : { bills: [] };
    return Promise.resolve(
      new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } }),
    );
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  setCurrentWalletId.mockReset();
});

const Where = () => <p data-testid="where">{useLocation().pathname}</p>;

function bell(app: boolean) {
  const asked: unknown[] = [];
  if (app)
    vi.stubGlobal("cloudbankApp", {
      postMessage: (m: string) => asked.push(JSON.parse(m)),
      addEventListener: (_: string, hear: (e: MessageEvent<string>) => void) => hearing.add(hear),
      removeEventListener: (_: string, hear: (e: MessageEvent<string>) => void) =>
        hearing.delete(hear),
    });
  const qc = makeQueryClient();
  qc.setQueryData(setupStatusQuery.queryKey, { needsSetup: false, app });
  qc.setQueryData(NOTIFICATION_SETTINGS_KEY, {
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  render(
    <QueryClientProvider client={qc}>
      <MantineProvider>
        <MemoryRouter>
          <NotificationBell />
          <Where />
        </MemoryRouter>
      </MantineProvider>
    </QueryClientProvider>,
  );
  return asked;
}

const tap = (entry: number) =>
  act(async () => {
    for (const hear of hearing) {
      hear({ data: JSON.stringify({ tapped: entry }) } as MessageEvent<string>);
    }
  });

it("opens what the tapped reminder of the Android app is about, in its wallet", async () => {
  expect(bell(true)).toEqual([{ do: "bell" }]);
  await tap(9);
  await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/schedules"));
  expect(setCurrentWalletId).toHaveBeenCalledWith(2);
  expect(posted.map(([url]) => url)).toEqual(["/api/v1/notifications/9/read"]);
  expect(screen.queryByText("Bills due 8")).toBeNull();
});

it.each([0, 7])("opens the bell itself for several, or one that is gone: %i", async (entry) => {
  bell(true);
  await tap(entry);
  await screen.findByText("Bills due 8");
  // The person sees them now, so no reminder repeats them.
  await waitFor(() => expect(posted).toEqual([["/api/v1/app/reminders/seen", '{"upTo":9}']]));
  expect(screen.getByTestId("where").textContent).toBe("/");
});

it("tells nobody what was seen in a browser", async () => {
  bell(false);
  act(() => screen.getByRole("button", { name: /notifications/i }).click());
  await screen.findByText("Bills due 8");
  expect(posted).toEqual([]);
});
