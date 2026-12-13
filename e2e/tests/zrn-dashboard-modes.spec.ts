import { expect, type Page, test } from "@playwright/test";

// The dashboard's three modes (#814). Base is the same for everyone and has
// nothing to edit; Custom ("Personalizzata") starts as Base and its sections
// are hidden, moved and reset from a drawer; the free grid (classic) stays only
// for a user who had already arranged it. The choice is per user, made in
// Settings, and survives a reload. Named "zrn-" so it runs after the main
// journey, whose admin it reuses; it puts the admin's preferences back at the end.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

type Prefs = Record<string, unknown>;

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

async function signIn(page: Page) {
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
    title: `Dashboard modes ${Date.now()}`,
    baseCurrency: "EUR",
  });
  await call(page, "POST", `/api/v1/wallets/${w.id}/accounts`, {
    name: "Checking",
    type: "checking",
    initialBalance: 10000,
  });
  await page.evaluate(
    (id) => localStorage.setItem("cb.currentWalletId", String(id)),
    w.id,
  );
}

const prefs = async (page: Page): Promise<Prefs> =>
  (await call(page, "GET", "/api/v1/auth/me")).preferences ?? {};

/** The admin's preferences with these changes (undefined removes a key). */
async function setPrefs(page: Page, change: Prefs) {
  const next = { ...(await prefs(page)), ...change };
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  await call(page, "PATCH", "/api/v1/auth/me", { preferences: next });
}

/** The live region dnd-kit speaks through. */
const live = (page: Page) => page.locator('[id^="DndLiveRegion"]');

/** The saved sections, row by row: "a,b|c|...". */
async function order(page: Page): Promise<string> {
  const s = (await prefs(page)).dashboardSections as
    { rows: { sections: { type: string }[] }[] } | undefined;
  return s
    ? s.rows.map((r) => r.sections.map((x) => x.type).join(",")).join("|")
    : "";
}

const modes = (page: Page) =>
  page.getByRole("radiogroup", { name: "Dashboard" });
const dashboardChoice = (page: Page, name: string) =>
  modes(page).getByRole("radio", { name, exact: true });
const pick = (page: Page, name: string) =>
  modes(page).getByText(name, { exact: true }).click();

test.use({ viewport: { width: 1440, height: 1000 } });

let saved: Prefs | undefined;

test.beforeEach(async ({ page }) => {
  await signIn(page);
  saved ??= await prefs(page);
  await setPrefs(page, {
    tutorialSeen: true,
    tourOffers: false,
    dashboardMode: undefined,
    dashboardSections: undefined,
    dashboardLayout: undefined,
  });
});

test.afterAll(async ({ browser }) => {
  if (!saved) return;
  const page = await browser.newPage();
  await signIn(page);
  await call(page, "PATCH", "/api/v1/auth/me", { preferences: saved });
  await page.close();
});

test("a new user gets Base, with nothing to edit and no classic grid on offer", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByTestId("base-dashboard")).toBeVisible();
  await expect(page.getByTestId("base-cashflow")).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit sections" })).toHaveCount(
    0,
  );
  await expect(page.locator('[data-tour="customize"]')).toHaveCount(0);

  await page.goto("/settings/personalization");
  await expect(dashboardChoice(page, "Base")).toBeChecked();
  await expect(dashboardChoice(page, "Custom")).toHaveCount(1);
  await expect(dashboardChoice(page, "Classic grid")).toHaveCount(0);
});

test("Custom is kept across reloads, and its drawer hides, moves and resets sections", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto("/settings/personalization");
  await pick(page, "Custom");
  await expect
    .poll(async () => (await prefs(page)).dashboardMode)
    .toBe("custom");
  await page.reload();
  await expect(dashboardChoice(page, "Custom")).toBeChecked();

  await page.goto("/");
  await page.getByRole("button", { name: "Edit sections" }).click();
  const drawer = page.getByRole("dialog", { name: "Edit sections" });
  await expect(drawer).toBeVisible();

  // Hide the latest transactions: saved by itself, and gone after a reload.
  // The switch's input is hidden inside the drawer's scroller: its track takes the click.
  const latest = drawer.getByTestId("sections-item-latest");
  await latest.locator(".mantine-Switch-track").click();
  await expect(
    latest.getByRole("switch", { name: "Show Latest transactions" }),
  ).not.toBeChecked();
  await expect
    .poll(async () =>
      JSON.stringify((await prefs(page)).dashboardSections ?? null),
    )
    .toContain('"latest","hidden":true');
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId("base-latest")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("base-dashboard")).toBeVisible();
  await expect(page.getByTestId("base-latest")).toHaveCount(0);

  // Move the forecast before the cash flow with the keyboard alone; each key
  // waits for what a screen reader hears.
  await page.getByRole("button", { name: "Edit sections" }).click();
  await drawer.getByRole("button", { name: "Move Next 30 days" }).focus();
  await page.keyboard.press("Space");
  await expect(live(page)).toHaveText(
    /^(Picked up Next 30 days\.|Next 30 days is over )/,
  );
  // dnd-kit takes the first arrow only once the pick-up has measured the list.
  await page.waitForTimeout(250);
  await page.keyboard.press("ArrowUp");
  await expect(live(page)).toContainText(
    "Next 30 days is over Cash flow, Row 1.",
  );
  await page.keyboard.press("Space");
  await expect(live(page)).toContainText("Next 30 days dropped in Row 1.");
  await expect
    .poll(async () => order(page))
    .toBe("forecast,cashflow|spending,budget|accounts|upcoming,latest");

  // Down into the next row, and down again into a row of its own.
  await drawer.getByRole("button", { name: "Move Next 30 days" }).focus();
  await page.keyboard.press("Space");
  await expect(live(page)).toHaveText(
    /^(Picked up Next 30 days\.|Next 30 days is over )/,
  );
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(150);
    if (/Row 2\.$/.test((await live(page).textContent()) ?? "")) break;
  }
  await page.keyboard.press("Space");
  await expect(live(page)).toContainText("Next 30 days dropped in Row 2.");
  await expect
    .poll(async () => order(page))
    .toMatch(/^cashflow\|[a-z,]*forecast[a-z,]*\|/);

  await drawer.getByRole("button", { name: "Move Accounts" }).focus();
  await page.keyboard.press("Space");
  await expect(live(page)).toHaveText(
    /^(Picked up Accounts\.|Accounts is over )/,
  );
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(150);
    if ((await live(page).textContent())?.includes("is over New row.")) break;
  }
  await page.keyboard.press("Space");
  await expect(live(page)).toContainText("Accounts dropped in New row.");
  // The row it left is gone; it sits alone at the end.
  await expect
    .poll(async () => order(page))
    .toMatch(/\|upcoming,latest\|accounts$/);

  // A pointer drag: the latest transactions up into the first row.
  const from = await drawer
    .getByRole("button", { name: "Move Latest transactions" })
    .boundingBox();
  const to = await drawer.getByTestId("sections-item-cashflow").boundingBox();
  await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(from!.x + 10, from!.y - 20, { steps: 5 });
  await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height - 4, {
    steps: 20,
  });
  await page.mouse.up();
  await expect
    .poll(async () => order(page).then((o) => o.split("|")[0]))
    .toContain("latest");
  // On the page too, in the same order.
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId("base-latest")).toHaveCount(0); // hidden earlier
  await page.getByRole("button", { name: "Edit sections" }).click();

  // Restore Base: the saved sections go, and every section is back.
  await drawer.getByRole("button", { name: "Restore Base" }).click();
  await page
    .getByRole("dialog", { name: "Restore Base?" })
    .getByRole("button", {
      name: "Restore Base",
    })
    .click();
  await expect
    .poll(async () => (await prefs(page)).dashboardSections)
    .toBeUndefined();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId("base-latest")).toBeVisible();
});

test("Custom adds sections from the catalogue, one account twice, kept across a reload until Restore Base", async ({
  page,
}) => {
  test.setTimeout(120_000);
  // A second account, for the second One account.
  const walletId = await page.evaluate(() =>
    localStorage.getItem("cb.currentWalletId"),
  );
  await call(page, "POST", `/api/v1/wallets/${walletId}/accounts`, {
    name: "Savings",
    type: "savings",
    initialBalance: 50000,
  });
  await setPrefs(page, { dashboardMode: "custom" });
  await page.goto("/");
  await page.getByRole("button", { name: "Edit sections" }).click();
  const drawer = page.getByRole("dialog", { name: "Edit sections" });
  const catalogue = drawer.getByTestId("sections-catalogue");
  await expect(catalogue).toBeVisible();

  // Goals goes in a new last row, and leaves the catalogue.
  await catalogue.getByTestId("sections-add-goals").click();
  await expect(drawer.getByTestId("sections-item-goals")).toBeVisible();
  await expect(catalogue.getByTestId("sections-add-goals")).toHaveCount(0);

  // One account, twice: each opens on its own account picker.
  const choose = async (key: string, account: string) => {
    const item = drawer.getByTestId(`sections-item-${key}`);
    await expect(item).toBeVisible();
    await item.getByLabel("Account", { exact: true }).click();
    await page.getByRole("option", { name: account, exact: true }).click();
    await expect(
      item.getByRole("button", { name: `Move ${account}`, exact: true }),
    ).toBeVisible();
  };
  await catalogue.getByTestId("sections-add-account").click();
  await choose("account-1", "Checking");
  await catalogue.getByTestId("sections-add-account").click();
  await choose("account-2", "Savings");
  await expect
    .poll(async () => order(page))
    .toMatch(/\|goals\|account\|account$/);

  await page.getByRole("button", { name: "Done" }).click();
  await page.reload();
  await expect(page.getByTestId("base-dashboard")).toBeVisible();
  await expect(page.getByTestId("base-goals")).toBeVisible();
  const accounts = page.getByTestId("base-account");
  await expect(accounts).toHaveCount(2);
  await expect(
    accounts.nth(0).getByRole("heading", { name: "Checking" }),
  ).toBeVisible();
  await expect(
    accounts.nth(1).getByRole("heading", { name: "Savings" }),
  ).toBeVisible();

  // Restore Base takes the added sections away.
  await page.getByRole("button", { name: "Edit sections" }).click();
  await drawer.getByRole("button", { name: "Restore Base" }).click();
  await page
    .getByRole("dialog", { name: "Restore Base?" })
    .getByRole("button", { name: "Restore Base" })
    .click();
  await expect
    .poll(async () => (await prefs(page)).dashboardSections)
    .toBeUndefined();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId("base-account")).toHaveCount(0);
  await expect(page.getByTestId("base-goals")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("base-cashflow")).toBeVisible();
  await expect(page.getByTestId("base-account")).toHaveCount(0);
});

test("a user who had arranged the free grid keeps it, and can go to Base and back", async ({
  page,
}) => {
  // A layout of before Base, changed from the default: the KPI strip alone.
  const layout = {
    version: 2,
    widgets: [{ id: "totals", type: "totals", x: 0, y: 0, w: 6, h: 2 }],
  };
  await setPrefs(page, { dashboardLayout: layout });
  await page.goto("/");
  await expect(page.locator('[data-tour="customize"]')).toBeVisible();
  await expect(page.getByTestId("base-dashboard")).toHaveCount(0);

  await page.goto("/settings/personalization");
  await expect(dashboardChoice(page, "Classic grid")).toBeChecked();
  await pick(page, "Base");
  await expect.poll(async () => (await prefs(page)).dashboardMode).toBe("base");
  await page.goto("/");
  await expect(page.getByTestId("base-dashboard")).toBeVisible();

  await page.goto("/settings/personalization");
  await pick(page, "Classic grid");
  await expect
    .poll(async () => (await prefs(page)).dashboardMode)
    .toBe("classic");
  await page.goto("/");
  await expect(page.locator('[data-tour="customize"]')).toBeVisible();
  // The grid is as it was: the classic view measures heights again, so only
  // what the user chose is compared.
  const kept = (await prefs(page)).dashboardLayout as typeof layout;
  expect(kept.widgets.map(({ type, x, w }) => ({ type, x, w }))).toEqual([
    { type: "totals", x: 0, w: 6 },
  ]);

  // Its tour plays, the steps Base points at left out.
  await page.getByRole("button", { name: "Tour of this page" }).click();
  await expect(page.locator("[data-tour-step]")).toBeVisible();
  await page.keyboard.press("Escape");
});
