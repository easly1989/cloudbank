import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { App } from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import { ConfirmProvider } from "./components/confirm";
import i18n, { i18nReady } from "./i18n";

type Routes = Record<string, { status?: number; body: unknown }>;

// Paths the app asked for that no test route covers. A request that falls
// through used to 404 in silence — react-query swallows it into an error state,
// and a test asserting on a static heading passes anyway. Collecting the misses
// and failing on them keeps a test from claiming a page works when none of its
// data ever arrived.
let unmatched: string[] = [];

function mockFetch(routes: Routes) {
  unmatched = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      // Match on the path alone: several endpoints carry a query string (the
      // dashboard always does), and keying on the whole URL matched none of them.
      const path = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0];
      const match = routes[path];
      if (!match) {
        unmatched.push(path);
        return new Response(JSON.stringify({ error: { code: "not_found", message: path } }), {
          status: 404,
        });
      }
      return new Response(JSON.stringify(match.body), { status: match.status ?? 200 });
    }),
  );
}

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderApp(route = "/", client = newClient()) {
  return render(
    <MantineProvider>
      <QueryClientProvider client={client}>
        <AuthProvider>
          {/* Mirrors main.tsx: pages call useConfirm, which throws without it. */}
          <ConfirmProvider>
            <MemoryRouter initialEntries={[route]}>
              <App />
            </MemoryRouter>
          </ConfirmProvider>
        </AuthProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
}

// App loads every page with React.lazy. The dashboard drags in ECharts,
// gridstack and TanStack Table, and transforming that graph takes seconds on a
// cold run — which the assertions below were unknowingly waiting on, on top of
// waiting for data. Resolving it once up front leaves the assertions timing what
// they are meant to time. The hook, not the test, absorbs the one-off cost.
beforeAll(async () => {
  // English loads on demand like every language (#835).
  await i18nReady;
  await import("./pages/DashboardPage");
}, 120_000);

afterEach(() => {
  vi.unstubAllGlobals();
  expect(unmatched, "the app requested endpoints the test does not mock").toEqual([]);
});

const admin = {
  id: 1,
  username: "admin",
  email: "",
  isAdmin: true,
  locale: "en",
  theme: "auto",
  disabled: false,
  createdAt: "2026-01-01T00:00:00Z",
};

describe("App routing", () => {
  it("shows the setup wizard on first run", async () => {
    mockFetch({
      "/api/v1/setup/status": { body: { needsSetup: true } },
      "/api/v1/auth/me": { status: 401, body: { error: { code: "unauthorized", message: "no" } } },
      "/api/v1/auth/config": { body: { oidc: { enabled: false, name: "" } } },
    });
    renderApp("/");
    expect(await screen.findByText("Create admin account")).toBeInTheDocument();
  });

  // The Android app's server (#1012): no account to make, only where they are.
  it("asks the app's person where the accounts are, and starts on the phone", async () => {
    const routes: Routes = {
      "/api/v1/setup/status": { body: { needsSetup: true, app: true } },
      "/api/v1/app/restore": { body: { outcome: "none", retype: [] } },
      "/api/v1/auth/me": { status: 401, body: { error: { code: "unauthorized", message: "no" } } },
      "/api/v1/app/start": { body: null },
    };
    mockFetch(routes);
    renderApp("/");
    expect(await screen.findByRole("radio", { name: "Phone" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Server" })).toBeDisabled();
    expect(screen.getByRole("columnheader", { name: "Server" })).toBeInTheDocument();
    expect(screen.getByRole("rowheader", { name: "Connected banks" })).toBeInTheDocument();

    routes["/api/v1/setup/status"] = { body: { needsSetup: false, app: true } };
    routes["/api/v1/auth/me"] = { body: admin };
    routes["/api/v1/wallets"] = { body: [] };
    routes["/api/v1/catalog/currencies"] = { body: [] };
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("Create your first wallet")).toBeInTheDocument();
    const [, start] = vi.mocked(fetch).mock.calls.find(([url]) => url === "/api/v1/app/start")!;
    expect(start?.method).toBe("POST");
    expect(new Headers(start?.headers).get("Accept-Language")).toBe("en");
  });

  it("asks again in the app when a start stopped halfway", async () => {
    mockFetch({
      "/api/v1/setup/status": { body: { needsSetup: false, app: true } },
      "/api/v1/app/restore": { body: { outcome: "none", retype: [] } },
      "/api/v1/auth/me": { status: 401, body: { error: { code: "unauthorized", message: "no" } } },
    });
    renderApp("/transactions");
    expect(await screen.findByRole("button", { name: "Continue" })).toBeEnabled();
  });

  // Also when the app was closed before it could say so (#1043).
  it("says in the app that the accounts are back, once", async () => {
    const routes: Routes = {
      "/api/v1/setup/status": { body: { needsSetup: false, app: true } },
      "/api/v1/auth/me": { body: { ...admin, locale: "it" } },
      "/api/v1/wallets": { body: [] },
      "/api/v1/catalog/currencies": { body: [] },
      "/api/v1/app/restore": { body: { outcome: "done", retype: [] } },
    };
    mockFetch(routes);
    renderApp("/setup");
    expect(await screen.findByText("I tuoi conti sono tornati")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Apri CloudBank" }));
    expect(await screen.findByText("Crea il tuo primo portafoglio")).toBeInTheDocument();
    const asked = vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/v1/app/restore");
    expect(asked.map(([, init]) => init?.method ?? "GET")).toEqual(["GET", "DELETE"]);
    await i18n.changeLanguage("en");
  });

  it("shows no page of before while a restore waits for its server", async () => {
    mockFetch({
      "/api/v1/setup/status": { body: { needsSetup: false, app: true } },
      "/api/v1/auth/me": { body: admin },
      "/api/v1/app/restore": { body: { outcome: "waiting", retype: [] } },
    });
    renderApp("/transactions");
    expect(await screen.findByText("Putting your accounts back…")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  describe("in the app, with someone in and no wallet (#1043)", () => {
    const backup = {
      createdAt: "2026-12-24T20:40:00Z",
      version: "3.22.0",
      size: 1,
      attachments: 0,
      missingAttachments: 0,
      wallets: [{ title: "Casa", transactions: 2 }],
      lastTransaction: null,
      retype: [],
    };
    const phone = (outcome: string): Routes => ({
      "/api/v1/setup/status": { body: { needsSetup: false, app: true } },
      "/api/v1/auth/me": { body: admin },
      "/api/v1/wallets": { body: [] },
      "/api/v1/catalog/currencies": { body: [] },
      "/api/v1/app/restore": { body: { outcome, retype: [] } },
    });
    const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    const pick = () =>
      fireEvent.change(document.querySelector("input[type=file]")!, {
        target: { files: [new File(["zip"], "a.zip")] },
      });

    it("restores from the first-wallet page, whatever the next server answers meanwhile", async () => {
      const routes = phone("none");
      mockFetch(routes);
      const qc = newClient();
      renderApp("/", qc);
      await screen.findByText("Create your first wallet");
      expect(screen.getByRole("button", { name: "I have a backup" })).toBeEnabled();
      routes["/api/v1/app/restore"] = { body: backup };
      pick();
      await screen.findByText("Is this the right backup?");
      routes["/api/v1/app/restore/apply"] = { body: null };
      routes["/api/v1/app/restore"] = { body: { outcome: "waiting", retype: [] } };
      press("Restore these accounts");
      await screen.findByText("Putting your accounts back…");
      await waitFor(() =>
        expect(qc.getQueryData(["app-restore"])).toMatchObject({ outcome: "waiting" }),
      );
      // The person comes back to the app: the pages ask who is in, and for the wallets.
      act(() => qc.setQueryData(["wallets"], [{ id: 1, title: "Casa" }]));
      expect(screen.getByText("Putting your accounts back…")).toBeInTheDocument();

      act(() => qc.setQueryData(["wallets"], []));
      routes["/api/v1/app/restore"] = { body: { outcome: "undone", retype: [] } };
      await screen.findByText("Your accounts did not come back", {}, { timeout: 3_000 });
      press("Back to the start");
      await waitFor(() =>
        expect(qc.getQueryData(["app-restore"])).toMatchObject({ outcome: "none" }),
      );
      expect(await screen.findByText("Create your first wallet")).toBeVisible();
    });

    it("goes back to the first-wallet page, also when the app was closed meanwhile", async () => {
      mockFetch(phone("undone"));
      renderApp("/");
      await screen.findByText("Your accounts did not come back");
      press("Back to the start");
      expect(await screen.findByText("Create your first wallet")).toBeInTheDocument();
      expect(screen.queryByRole("radio")).toBeNull();
    });
  });

  it("shows the login page when not authenticated", async () => {
    mockFetch({
      "/api/v1/setup/status": { body: { needsSetup: false } },
      "/api/v1/auth/me": { status: 401, body: { error: { code: "unauthorized", message: "no" } } },
      "/api/v1/auth/config": { body: { oidc: { enabled: false, name: "" } } },
    });
    renderApp("/");
    expect(await screen.findByText("Sign in to CloudBank")).toBeInTheDocument();
  });

  it("shows the first-wallet wizard when authenticated with no wallets", async () => {
    mockFetch({
      "/api/v1/setup/status": { body: { needsSetup: false } },
      "/api/v1/auth/me": { body: admin },
      "/api/v1/wallets": { body: [] },
      "/api/v1/catalog/currencies": {
        body: [{ code: "EUR", name: "Euro", symbol: "€", fracDigits: 2, symbolPrefix: false }],
      },
    });
    renderApp("/");
    expect(await screen.findByText("Create your first wallet")).toBeInTheDocument();
    // Only the Android app has a backup to restore here (#1043).
    expect(screen.queryByRole("button", { name: "I have a backup" })).toBeNull();
  });

  it("shows the dashboard when authenticated with a wallet", async () => {
    const wallet = {
      id: 1,
      title: "Home",
      ownerName: "",
      role: "owner",
      createdAt: "2026-01-01T00:00:00Z",
    };
    const eur = { code: "EUR", name: "Euro", symbol: "€", fracDigits: 2, symbolPrefix: false };
    mockFetch({
      "/api/v1/setup/status": { body: { needsSetup: false } },
      "/api/v1/auth/me": { body: admin },
      "/api/v1/wallets": { body: [wallet] },
      "/api/v1/notifications": { body: { items: [], unread: 0 } },
      // The bell sends the browser's time zone when the server has another (#692).
      "/api/v1/notifications/settings": {
        body: { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      },
      "/api/v1/version": { body: { version: "test" } },
      // The sidebar shows AI insights only while the AI writes reports (#696).
      "/api/v1/ai/settings": {
        body: {
          enabled: false,
          baseUrl: "",
          model: "",
          hasKey: false,
          features: { suggest: false, entry: false, mail: false, reports: false, budgets: false },
          walletsOff: [],
          monthlyLimit: 200,
          used: 0,
          motion: true,
          local: false,
        },
      },
      // The admin's new-version check (#582): a local build, never checked.
      "/api/v1/admin/updates": {
        body: { enabled: true, allowed: true, channel: "", current: "test", available: false },
      },
      "/api/v1/wallets/1/dashboard": {
        body: {
          // One real account, so the assertion below proves the response was
          // read and rendered, rather than a static heading being present.
          accounts: [
            {
              id: 7,
              name: "Bank of Nowhere",
              type: "bank",
              groupName: "",
              closed: false,
              noSummary: false,
              bank: 1000,
              today: 1000,
              future: 1000,
              currency: eur,
              currencyId: 1,
            },
          ],
          totals: { bank: 1000, today: 1000, future: 1000 },
          baseCurrency: eur,
          topCategories: [],
          incomeExpense: [],
          from: "2026-06-01",
          to: "2026-06-30",
          upcoming: [],
        },
      },
      // The overview also asks what needs attention. Without these the four
      // queries fail and the page settles into an error state that happens to
      // look close enough to pass a loose assertion.
      "/api/v1/wallets/1/transactions/review/counts": { body: { needsCategory: 0, duplicates: 0 } },
      "/api/v1/wallets/1/bills": {
        body: { from: "", to: "", baseCurrency: eur, bills: [], totalDue: 0, overdue: 0, due: 0 },
      },
      "/api/v1/wallets/1/goals": { body: [] },
      // No pins: the Mine band (#903) is not drawn.
      "/api/v1/wallets/1/dashboard/pins": { body: [] },
      // Widgets on the default dashboard ask for these; empty lists are enough,
      // but leaving them out would put those widgets into an error state.
      "/api/v1/wallets/1/accounts": { body: [] },
      "/api/v1/wallets/1/templates": { body: [] },
      "/api/v1/wallets/1/schedules": { body: [] },
      "/api/v1/wallets/1/budgets/report": {
        body: { rows: [], totalBudget: 0, totalActual: 0, from: "", to: "" },
      },
      // The Base dashboard's accounts sparklines and latest transactions (#814).
      "/api/v1/wallets/1/reports/balance": {
        body: { buckets: [], series: [], total: [], startTotal: 0, todayTotal: 0, asOf: "" },
      },
      "/api/v1/wallets/1/transactions": { body: { transactions: [], total: 0 } },
    });
    renderApp("/");
    // Assert on data from the response, not on chrome that renders regardless.
    expect(await screen.findByText("Bank of Nowhere")).toBeInTheDocument();
  });
});

describe("linking a phone", () => {
  const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
  const APP = "io.github.easly1989.cloudbank://linked";

  // The page as the app opens it, signed out: signing in comes back to it.
  async function signInTo(query: string, locale = "en") {
    mockFetch({
      "/api/v1/setup/status": { body: { needsSetup: false } },
      "/api/v1/auth/me": { status: 401, body: { error: { code: "unauthorized", message: "no" } } },
      "/api/v1/auth/config": { body: { oidc: { enabled: false, name: "" }, passwordLogin: true } },
      "/api/v1/auth/login": { body: { ...admin, locale } },
      "/api/v1/wallets": { body: [] },
      "/api/v1/catalog/currencies": { body: [] },
      "/api/v1/auth/logout": { body: null },
      "/api/v1/auth/phones/link": { status: 201, body: { code: "one-time" } },
    });
    renderApp(`/link-phone?${query}`);
    await signIn();
  }

  async function signIn() {
    fireEvent.change(await screen.findByLabelText(/Username/), { target: { value: "admin" } });
    fireEvent.change(screen.getByLabelText(/Password/), { target: { value: "supersecret" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  }

  it("keeps the request across the sign-in and hands the code to the app alone", async () => {
    // An address in the request changes nothing: the app's is fixed.
    await signInTo(
      `challenge=${challenge}&state=s-1&name=Pixel+8&redirect_uri=https://evil.example`,
    );
    expect(await screen.findByLabelText("Phone name")).toHaveValue("Pixel 8");
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    expect(await screen.findByRole("link", { name: "Open the app" })).toHaveAttribute(
      "href",
      `${APP}?code=one-time&state=s-1`,
    );
    const [, init] = vi
      .mocked(fetch)
      .mock.calls.find(([url]) => String(url).endsWith("/auth/phones/link"))!;
    expect(JSON.parse(String(init?.body))).toEqual({ name: "Pixel 8", challenge });
  });

  it("links with Enter, but not without a name", async () => {
    await signInTo(`challenge=${challenge}&state=s-1`);
    const field = await screen.findByLabelText("Phone name");
    expect(field).toHaveAccessibleDescription(/Type a name/);
    fireEvent.submit(field.closest("form")!);
    await new Promise((r) => setTimeout(r, 20)); // a request would have left by now
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith("/link"))).toBe(false);
    fireEvent.change(field, { target: { value: "Pixel 8" } });
    expect(screen.queryByText("Type a name")).toBeNull();
    expect(screen.getByRole("button", { name: "Link" })).toHaveAttribute("type", "submit");
    fireEvent.submit(field.closest("form")!);
    expect(await screen.findByRole("heading", { name: "Back to the app" })).toHaveFocus();
    const asked = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/link"));
    expect(asked).toHaveLength(1);
    expect(JSON.parse(String(asked[0][1]?.body)).name).toBe("Pixel 8");
  });

  it("lets someone else sign in, and keeps the request", async () => {
    await signInTo(`challenge=${challenge}&state=s-1&name=Pixel+8`);
    fireEvent.click(await screen.findByRole("button", { name: "Not you? Sign out" }));
    await screen.findByRole("button", { name: "Sign in" });
    await signIn();
    expect(await screen.findByLabelText("Phone name")).toHaveValue("Pixel 8");
  });

  it("tells the app when the user says no", async () => {
    await signInTo(`challenge=${challenge}&state=s-1&name=Pixel+8`);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("link", { name: "Open the app" })).toHaveAttribute(
      "href",
      `${APP}?error=cancelled&state=s-1`,
    );
  });

  it("speaks the user's language, not the browser's", async () => {
    await signInTo(`challenge=${challenge}&state=s-1&name=Pixel+8`, "it");
    expect(await screen.findByText("Vuoi collegare questo telefono?")).toBeInTheDocument();
    await i18n.changeLanguage("en");
  });

  it("asks nothing when the request is incomplete", async () => {
    await signInTo("challenge=short&state=s-1&name=Pixel+8");
    expect(await screen.findByText("This link does not work")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Link" })).toBeNull();
  });
});
