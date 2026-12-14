import { expect, type Page, test } from "@playwright/test";

// Pins (#903): an account, a budget line, a goal or a report pinned from its
// page shows in the dashboard's "Mine" band, in Base and in Custom, after a
// reload; it is unpinned from the band (with an undo) or from its page; with
// six pinned, Pin is off and says why, and the server refuses a seventh. The
// classic grid shows the band too, and a phone shows it in two columns. Each
// test makes its own wallet, so the admin's other wallets keep their pins; the
// admin's preferences are put back.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

async function call(page: Page, method: string, url: string, body?: unknown) {
  return page.evaluate(
    async ({ method, url, body, h }) => {
      const r = await fetch(url, {
        method,
        headers: h,
        body: body ? JSON.stringify(body) : undefined,
      });
      return r.status === 204 ? null : r.json();
    },
    { method, url, body, h: H },
  );
}

type Prefs = Record<string, unknown>;
const prefs = async (page: Page): Promise<Prefs> =>
  (await call(page, "GET", "/api/v1/auth/me")).preferences ?? {};

/** Signs in and makes a wallet with an account, a budget line and a goal. */
async function setUp(page: Page) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const { needsSetup } = await call(page, "GET", "/api/v1/setup/status");
  await call(
    page,
    "POST",
    needsSetup ? "/api/v1/setup" : "/api/v1/auth/login",
    needsSetup
      ? { username: "admin", email: "a@b.com", password: "supersecret1" }
      : { username: "admin", password: "supersecret1" },
  );
  const w = await call(page, "POST", "/api/v1/wallets", {
    title: `Pins ${Date.now()}`,
    baseCurrency: "EUR",
  });
  const base = `/api/v1/wallets/${w.id}`;
  const acc = await call(page, "POST", `${base}/accounts`, {
    name: "Savings",
    type: "savings",
    initialBalance: 1060000,
  });
  const cat = await call(page, "POST", `${base}/categories`, { name: "Groceries" });
  await call(page, "PUT", `${base}/budgets/${cat.id}`, { mode: "same", same: -38000 });
  const goal = await call(page, "POST", `${base}/goals`, {
    name: "Concert tickets",
    targetAmount: 18000,
  });
  await page.evaluate(
    (id) => localStorage.setItem("cb.currentWalletId", String(id)),
    w.id,
  );
  return { base, acc, cat, goal };
}

const PINNED = "Pinned. It is in Mine, on the dashboard.";
const UNPINNED = "Unpinned from the dashboard.";

/** Opens a row's ⋯ menu, picks the pin item and waits for what it says. */
async function pinFromMenu(page: Page, name: string, label: string, says?: string) {
  await page.getByRole("button", { name: `Actions for ${name}` }).first().click();
  await page.getByRole("menuitem", { name: label }).click();
  if (says) await expect(page.getByText(says).last()).toBeVisible();
}

const band = (page: Page) => page.getByTestId("pin-band");

/** Asks the server for a seventh pin and gives back its error code. */
async function pins7(page: Page, base: string) {
  const r = await call(page, "POST", `${base}/dashboard/pins`, {
    kind: "report",
    report: "tab=cashflow&p=month",
  });
  return r?.error?.code as string | undefined;
}

test.use({ viewport: { width: 1440, height: 1000 } });

let saved: Prefs | undefined;

test.beforeEach(async ({ page }) => {
  await setUp(page);
  saved ??= await prefs(page);
  await call(page, "PATCH", "/api/v1/auth/me", {
    preferences: { ...saved, tutorialSeen: true, tourOffers: false, dashboardMode: "base" },
  });
});

test.afterAll(async ({ browser }) => {
  if (!saved) return;
  const page = await browser.newPage();
  await setUp(page);
  await call(page, "PATCH", "/api/v1/auth/me", { preferences: saved });
  await page.close();
});

test("items pinned from their pages show in Mine, in Base and Custom, and unpin from both places", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto("/");
  await expect(page.getByTestId("base-dashboard")).toBeVisible();
  await expect(band(page)).toHaveCount(0);

  await page.goto("/accounts");
  await pinFromMenu(page, "Savings", "Pin to dashboard", PINNED);

  await page.goto("/budget");
  await pinFromMenu(page, "Groceries", "Pin to dashboard", PINNED);

  await page.goto("/goals");
  await pinFromMenu(page, "Concert tickets", "Pin to dashboard", PINNED);

  await page.goto("/reports?tab=cashflow&p=year");
  await page.getByRole("button", { name: "Pin to dashboard" }).click();
  await expect(page.getByRole("button", { name: "Unpin from dashboard" })).toBeVisible();

  // After a reload, in Base: four cards, each a link back to its item.
  await page.goto("/");
  await page.reload();
  await expect(band(page).getByRole("heading", { name: "Mine" })).toBeVisible();
  await expect(band(page).getByText("4 of 6 pinned")).toBeVisible();
  await expect(band(page).getByRole("link", { name: "Savings" })).toHaveAttribute(
    "href",
    /\/transactions\?account=\d+/,
  );
  await expect(band(page).getByRole("link", { name: "Groceries" })).toBeVisible();
  await expect(band(page).getByRole("link", { name: "Concert tickets" })).toBeVisible();
  await expect(band(page).getByRole("link", { name: "Cash flow" })).toHaveAttribute(
    "href",
    "/reports?p=year&tab=cashflow",
  );
  await expect(band(page).getByTestId("pin-account")).toContainText("10,600.00");

  // Custom shows the same band.
  await call(page, "PATCH", "/api/v1/auth/me", {
    preferences: { ...(await prefs(page)), dashboardMode: "custom" },
  });
  await page.reload();
  await expect(band(page).getByText("4 of 6 pinned")).toBeVisible();

  // Unpinned from the band: focus moves to the next card's unpin button, and
  // the undo pins it again, last.
  await band(page).getByRole("button", { name: "Unpin Savings" }).click();
  await expect(band(page).getByTestId("pin-account")).toHaveCount(0);
  await expect(band(page).getByText("3 of 6 pinned")).toBeVisible();
  await expect(band(page).getByRole("button", { name: "Unpin Groceries" })).toBeFocused();
  await page.getByTestId("unpin-toast").getByRole("button", { name: "Undo" }).click();
  await expect(band(page).getByText("4 of 6 pinned")).toBeVisible();
  await expect(band(page).getByTestId("pin-account").last()).toBeVisible();
  await band(page).getByRole("button", { name: "Unpin Savings" }).click();
  await expect(band(page).getByText("3 of 6 pinned")).toBeVisible();

  // Unpinned from its page: the action toggles.
  await page.goto("/goals");
  await pinFromMenu(page, "Concert tickets", "Unpin from dashboard", UNPINNED);
  await page.goto("/reports?tab=cashflow&p=year");
  await page.getByRole("button", { name: "Unpin from dashboard" }).click();
  await expect(page.getByRole("button", { name: "Pin to dashboard" })).toBeVisible();

  await page.goto("/");
  await expect(band(page).getByTestId("pin-budget")).toBeVisible();
  await expect(band(page).getByTestId("pin-goal")).toHaveCount(0);
  await expect(band(page).getByTestId("pin-report")).toHaveCount(0);
  await band(page).getByRole("button", { name: "Unpin Groceries" }).click();
  await expect(band(page)).toHaveCount(0);
});

test("with six pinned, Pin is off and says why; the server refuses a seventh", async ({ page }) => {
  const { base } = await setUp(page);
  for (const tab of ["spending", "cashflow", "balances", "vehicle"])
    await call(page, "POST", `${base}/dashboard/pins`, { kind: "report", report: `tab=${tab}` });
  await call(page, "POST", `${base}/dashboard/pins`, { kind: "report", report: "p=year&tab=spending" });

  await page.goto("/goals");
  await pinFromMenu(page, "Concert tickets", "Pin to dashboard", PINNED);
  await page.goto("/accounts");
  await page.getByRole("button", { name: "Actions for Savings" }).first().click();
  const item = page.getByRole("menuitem", { name: /Pin to dashboard/ });
  await expect(item).toBeDisabled();
  await expect(item).toContainText("You can pin at most 6 items.");
  await page.keyboard.press("Escape");
  // A pinned item still unpins from its page.
  await page.goto("/goals");
  await page.getByRole("button", { name: "Actions for Concert tickets" }).first().click();
  await expect(page.getByRole("menuitem", { name: "Unpin from dashboard" })).toBeEnabled();
  await page.keyboard.press("Escape");
  // The Reports button is off too.
  await page.goto("/reports?tab=balances&p=year");
  await expect(page.getByRole("button", { name: "Pin to dashboard" })).toHaveAttribute(
    "data-disabled",
    "true",
  );
  // A seventh asked of the server directly is refused.
  expect(await pins7(page, base)).toBe("pins_full");

  await page.goto("/");
  await expect(band(page).getByText("6 of 6 pinned")).toBeVisible();
  await expect(band(page).getByTestId("pin-account")).toHaveCount(0);
});

test("the classic grid shows the band, and a phone shows it in two columns", async ({ page }) => {
  const { base, acc } = await setUp(page);
  await call(page, "POST", `${base}/dashboard/pins`, { kind: "account", accountId: acc.id });
  await call(page, "POST", `${base}/dashboard/pins`, { kind: "report", report: "tab=balances" });
  await call(page, "PATCH", "/api/v1/auth/me", {
    preferences: {
      ...(await prefs(page)),
      dashboardMode: "classic",
      dashboardLayout: {
        version: 2,
        widgets: [{ id: "totals", type: "totals", x: 0, y: 0, w: 6, h: 2 }],
      },
    },
  });
  await page.goto("/");
  await expect(page.locator('[data-tour="customize"]')).toBeVisible();
  await expect(band(page).getByText("2 of 6 pinned")).toBeVisible();
  // The report card leads with its tab's figure: what the accounts hold today.
  await expect(band(page).getByTestId("pin-report")).toContainText("10,600.00");

  await call(page, "PATCH", "/api/v1/auth/me", {
    preferences: { ...(await prefs(page)), dashboardMode: "base" },
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const account = band(page).getByTestId("pin-account");
  const report = band(page).getByTestId("pin-report");
  await account.scrollIntoViewIfNeeded();
  const [a, r] = [await account.boundingBox(), await report.boundingBox()];
  expect(a && r && Math.abs(a.y - r.y) < 1 && r.x > a.x).toBe(true);
  const unpin = await account.getByRole("button", { name: "Unpin Savings" }).boundingBox();
  expect(unpin && unpin.width >= 44 && unpin.height >= 44).toBe(true);
});
