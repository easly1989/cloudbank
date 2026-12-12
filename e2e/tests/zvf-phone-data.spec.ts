import { type Locator, type Page, expect, test } from "@playwright/test";

// Categories, Payees, Tags, Rules, Templates, Currencies and Import on a phone
// (#925, the #824 mockup): each list is two-line cards that fit the width at
// 390 and 320px, the page's own search is the bar's Find, its filters are in
// the Filters slot and its Add in the middle. Named "zvf-" so it runs after
// the main journey, whose admin it reuses; it also sets itself up.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});

const pad = (n: number) => String(n).padStart(2, "0");
const civil = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const now = new Date();
const day = (n: number) =>
  civil(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n));

async function seed(page: Page) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  return page.evaluate(
    async ({ H, d }) => {
      const call = async (method: string, url: string, body?: unknown) => {
        const r = await fetch(url, {
          method,
          headers: H,
          body: body ? JSON.stringify(body) : undefined,
        });
        if (!r.ok)
          throw new Error(`${method} ${url}: ${r.status} ${await r.text()}`);
        return r.status === 204 ? null : r.json();
      };
      const needsSetup = (await call("GET", "/api/v1/setup/status"))
        .needsSetup as boolean;
      await call(
        "POST",
        needsSetup ? "/api/v1/setup" : "/api/v1/auth/login",
        needsSetup
          ? { username: "admin", email: "a@b.com", password: "supersecret1" }
          : { username: "admin", password: "supersecret1" },
      );
      const me = await call("GET", "/api/v1/auth/me");
      await call("PATCH", "/api/v1/auth/me", {
        preferences: {
          ...(me.preferences ?? {}),
          tutorialSeen: true,
          tourOffers: false,
        },
      });
      const w = await call("POST", "/api/v1/wallets", {
        title: `Phone data ${Date.now()}`,
        baseCurrency: "EUR",
      });
      localStorage.setItem("cb.currentWalletId", String(w.id));
      const base = `/api/v1/wallets/${w.id}`;
      const checking = await call("POST", `${base}/accounts`, {
        name: "Checking",
        type: "bank",
        initialBalance: 400000,
      });
      const cat = (name: string, parentId?: number, isIncome = false) =>
        call("POST", `${base}/categories`, { name, parentId, isIncome });
      const food = await cat("Food");
      const groceries = await cat("Groceries", food.id);
      const dining = await cat("Dining", food.id);
      const transport = await cat("Transport");
      const fuel = await cat("Fuel", transport.id);
      await cat("Gifts");
      const salary = await cat("Salary", undefined, true);
      const payee = (name: string, defaultCategoryId?: number) =>
        call("POST", `${base}/payees`, { name, defaultCategoryId });
      const shop = await payee("Supermarket", groceries.id);
      const petrol = await payee("Petrol station");
      const employer = await payee("Employer", salary.id);
      await payee("Landlord");
      const txn = (
        date: string,
        amount: number,
        payeeId: number,
        categoryId: number,
        tags: string[] = [],
      ) =>
        call("POST", `${base}/transactions`, {
          accountId: checking.id,
          date,
          amount,
          payeeId,
          categoryId,
          tags,
        });
      await txn(d.m2, -6500, shop.id, groceries.id);
      await txn(d.m9, -4820, shop.id, groceries.id, ["holiday"]);
      await txn(d.m3, -6000, petrol.id, fuel.id, ["car"]);
      await txn(d.m20, -5500, petrol.id, fuel.id, ["car"]);
      await txn(d.m5, -3000, shop.id, dining.id, ["holiday"]);
      await txn(d.m1, 245000, employer.id, salary.id);
      await call("POST", `${base}/tags`, { name: "christmas" });
      const rule = (pattern: string, setCategoryId: number) =>
        call("POST", `${base}/assignments`, {
          matchField: "payee",
          matchType: "contains",
          pattern,
          setCategoryId,
          setTags: [],
          applyOnManual: true,
          applyOnImport: true,
        });
      await rule("Supermarket", groceries.id);
      await rule("Petrol", fuel.id);
      await call("POST", `${base}/templates`, {
        name: "Weekly shop",
        accountId: checking.id,
        amount: -6500,
        payeeId: shop.id,
        categoryId: groceries.id,
      });
      const landlord = await payee("Rent office");
      const rent = await call("POST", `${base}/templates`, {
        name: "Rent",
        accountId: checking.id,
        amount: -75000,
        payeeId: landlord.id,
      });
      await call("POST", `${base}/schedules`, {
        templateId: rent.id,
        unit: "month",
        everyN: 1,
        nextDue: d.p10,
        autoPost: false,
      });
      const usd = await call("POST", `${base}/currencies`, { isoCode: "USD" });
      // A rate typed by hand, so nothing hangs on the ECB.
      await call("PATCH", `${base}/currencies/${usd.id}`, { rate: 0.88 });
    },
    {
      H,
      d: {
        m1: day(-1),
        m2: day(-2),
        m3: day(-3),
        m5: day(-5),
        m9: day(-9),
        m20: day(-20),
        p10: day(10),
      },
    },
  );
}

/** How far the page, or any list on it, scrolls sideways. */
const sideways = (page: Page) =>
  page.evaluate(() => {
    const doc =
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth;
    const lists = Array.from(
      document.querySelectorAll<HTMLElement>("main *"),
    ).filter((el) => {
      const x = getComputedStyle(el).overflowX;
      return (
        (x === "auto" || x === "scroll") && el.scrollWidth > el.clientWidth + 1
      );
    });
    return { doc, lists: lists.map((el) => el.className || el.tagName) };
  });

async function noSideways(page: Page) {
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect
      .poll(() => sideways(page), { message: `at ${width}px` })
      .toEqual({ doc: 0, lists: [] });
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

/** At the bottom of the page, the last card ends above the raised +. */
async function lastClear(page: Page, last: Locator) {
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect
    .poll(async () => {
      const box = (await last.boundingBox())!;
      const disc = (await page
        .locator("[data-phone-bar] [class*=disc]")
        .boundingBox())!;
      return box.y + box.height <= disc.y + 0.5;
    })
    .toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
}

const bar = (page: Page) =>
  page.getByRole("navigation", { name: "Page actions" });

/** The bar's Find, then the words typed in the field it brings up. */
async function find(page: Page, label: string, text: string) {
  const field = page.getByRole("textbox", { name: label });
  await bar(page).getByRole("button", { name: label }).tap();
  await expect(field).toBeFocused();
  await expect(field).toBeVisible();
  await field.fill(text);
  return field;
}

/** Opens the bar's Filters and picks a row of its sheet. */
async function filter(page: Page, title: string, choice: string) {
  await bar(page)
    .getByRole("button", { name: /^Filters/ })
    .tap();
  const sheet = page.getByRole("dialog", { name: title });
  await sheet.getByRole("button", { name: choice, exact: true }).tap();
  await expect(sheet).toBeHidden();
}

/** Escape until the sheet is gone: the first may close a list open in it. */
async function closeDialog(page: Page) {
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 500 });
  }).toPass();
}

test("Categories, Payees, Tags, Rules, Templates, Currencies and Import on a phone", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await seed(page);

  await test.step("Categories: a card per section, a band per group", async () => {
    await page.goto("/categories");
    const spending = page.getByRole("region", { name: "Spending" });
    await expect(spending).toContainText("Groceries");
    await expect(page.getByRole("region", { name: "Income" })).toContainText(
      "Salary",
    );
    // No sign on a section's amounts: the section says which way they go.
    await expect(
      spending.getByRole("button", { name: /^Groceries/ }),
    ).toContainText(/113[,.]20/);
    await expect(
      spending.getByRole("button", { name: /^Groceries/ }),
    ).not.toContainText("-");
    // The search is out of sight until the bar's Find brings it: a 1px box.
    const field = page.getByRole("textbox", { name: "Find a category" });
    const hidden = page.locator('[data-shown="no"]').filter({ has: field });
    await expect(hidden).toHaveCount(1);
    expect((await hidden.boundingBox())!.width).toBeLessThanOrEqual(1);
    await noSideways(page);
    await lastClear(page, page.getByRole("button", { name: /^Salary/ }));

    await find(page, "Find a category", "groc");
    await expect(
      spending.getByRole("button", { name: /^Groceries/ }),
    ).toBeVisible();
    await expect(spending.getByRole("button", { name: /^Dining/ })).toHaveCount(
      0,
    );
    // Found once, it stays in full.
    expect((await field.boundingBox())!.width).toBeGreaterThan(200);
    await field.fill("");

    await filter(page, "Show", "Income");
    await expect(page.getByRole("region", { name: "Spending" })).toHaveCount(0);
    await expect(
      bar(page).getByRole("button", { name: "Filters, 1" }),
    ).toBeVisible();
    await filter(page, "Show", "Unused in 12 months");
    await expect(page.getByRole("button", { name: /^Gifts/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Groceries/ })).toHaveCount(
      0,
    );
    await filter(page, "Show", "All");

    await bar(page)
      .getByRole("button", { name: /Add category/ })
      .tap();
    await expect(
      page.getByRole("dialog", { name: "New category" }),
    ).toBeVisible();
    await closeDialog(page);
    // A band opens its group (+ Subcategory is there), a card its category.
    const food = page.getByRole("button", { name: /^Food/ });
    expect((await food.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await food.tap();
    await expect(page.getByRole("dialog")).toContainText("Food");
    await closeDialog(page);
    await spending.getByRole("button", { name: /^Dining/ }).tap();
    await expect(page.getByRole("dialog")).toContainText("Dining");
    await closeDialog(page);
  });

  await test.step("Payees: two-line cards, Use it, the order in Filters", async () => {
    await page.goto("/payees");
    const list = page.getByTestId("payees-phone");
    await expect(
      list.getByRole("button", { name: "Supermarket" }),
    ).toBeVisible();
    await expect(page.getByText("Sorted by amount, descending")).toBeVisible();
    await noSideways(page);

    await find(page, "Find a payee", "super");
    await expect(
      list.getByRole("button", { name: "Supermarket" }),
    ).toBeVisible();
    await expect(
      list.getByRole("button", { name: "Petrol station", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("textbox", { name: "Find a payee" }).fill("");

    await filter(page, "Show", "No default category");
    await expect(list.getByRole("button", { name: "Supermarket" })).toHaveCount(
      0,
    );
    await expect(
      list.getByRole("button", { name: "Petrol station", exact: true }),
    ).toBeVisible();
    // The order is the same sheet's second group.
    await filter(page, "Show", "Payee");
    await expect(
      page.getByText("No default category · Sorted by name, ascending"),
    ).toBeVisible();
    // The order in force, picked again, turns round.
    await filter(page, "Show", "Payee");
    await expect(
      page.getByText("No default category · Sorted by name, descending"),
    ).toBeVisible();
    await expect(
      bar(page).getByRole("button", { name: "Filters, 2" }),
    ).toBeVisible();
    // Use it makes the usual category the default, in one tap.
    const use = list.getByRole("button", {
      name: "Use it: Fuel as the default for Petrol station",
    });
    expect((await use.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await use.tap();
    await expect(
      list.getByRole("button", { name: "Petrol station", exact: true }),
    ).toHaveCount(0);
    await filter(page, "Show", "All");
    // Filed now: the whole card is its button again, Fuel on its second line.
    await expect(
      list.getByRole("button", { name: /^Petrol station/ }),
    ).toContainText("Fuel");

    await bar(page)
      .getByRole("button", { name: /Add payee/ })
      .tap();
    await expect(page.getByRole("dialog", { name: "New payee" })).toBeVisible();
    await closeDialog(page);
    await list.getByRole("button", { name: "Supermarket" }).tap();
    await expect(page.getByRole("dialog")).toContainText("Supermarket");
    await closeDialog(page);
  });

  await test.step("Tags: the tag, its amount, what it was mostly in", async () => {
    await page.goto("/tags");
    const list = page.getByTestId("tags-phone");
    await expect(list.getByRole("button", { name: /^car/ })).toContainText(
      "mostly Fuel",
    );
    await noSideways(page);
    await find(page, "Find a tag", "holi");
    await expect(list.getByRole("button", { name: /^holiday/ })).toBeVisible();
    await expect(list.getByRole("button", { name: /^car/ })).toHaveCount(0);
    await page.getByRole("textbox", { name: "Find a tag" }).fill("");
    await filter(page, "Show", "Unused in 12 months");
    await expect(
      list.getByRole("button", { name: /^christmas/ }),
    ).toBeVisible();
    await expect(list.getByRole("button", { name: /^car/ })).toHaveCount(0);
    await filter(page, "Show", "All");
    await bar(page)
      .getByRole("button", { name: /Add tag/ })
      .tap();
    await expect(page.getByRole("dialog", { name: "New tag" })).toBeVisible();
    await closeDialog(page);
    await list.getByRole("button", { name: /^car/ }).tap();
    await expect(page.getByRole("dialog")).toContainText("car");
    await closeDialog(page);
  });

  await test.step("Rules: the sentence on two lines, ▶ and ⋯ beside", async () => {
    await page.goto("/assignments");
    const list = page.getByTestId("rules-table");
    const first = list.getByRole("button", {
      name: /When the payee contains Supermarket/,
    });
    await expect(first).toBeVisible();
    // No filter on this page: the slot stays empty.
    await expect(
      bar(page).getByRole("button", { name: /^Filters/ }),
    ).toHaveCount(0);
    const play = list.getByRole("button", {
      name: "Apply rule 1 to its transactions",
    });
    expect((await play.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await noSideways(page);
    await list.getByRole("button", { name: "Actions for rule 1" }).tap();
    await expect(
      page.getByRole("menuitem", { name: "Move down" }),
    ).toBeEnabled();
    await page.keyboard.press("Escape");

    await find(page, "Find a rule", "Petrol");
    await expect(first).toHaveCount(0);
    await expect(
      list.getByRole("button", { name: /When the payee contains Petrol/ }),
    ).toBeVisible();
    await page.getByRole("textbox", { name: "Find a rule" }).fill("");

    await bar(page)
      .getByRole("button", { name: /New rule/ })
      .tap();
    await expect(page.getByRole("dialog", { name: "New rule" })).toBeVisible();
    await closeDialog(page);
    await first.tap();
    await expect(page.getByRole("dialog", { name: "Edit rule" })).toBeVisible();
    await closeDialog(page);
  });

  await test.step("Templates: two bands, quick entry and schedules", async () => {
    await page.goto("/templates");
    const quick = page.getByTestId("templates-quick");
    await expect(
      quick.getByRole("button", { name: /^Weekly shop/ }),
    ).toContainText("Groceries");
    await expect(
      page
        .getByTestId("templates-scheduled")
        .getByRole("button", { name: /^Rent/ }),
    ).toContainText("Every month");
    await noSideways(page);
    await find(page, "Find a template", "weekly");
    await expect(page.getByTestId("templates-scheduled")).toHaveCount(0);
    await page.getByRole("textbox", { name: "Find a template" }).fill("");
    await bar(page)
      .getByRole("button", { name: /Add template/ })
      .tap();
    await expect(
      page.getByRole("dialog", { name: "New template" }),
    ).toBeVisible();
    await closeDialog(page);
    await quick.getByRole("button", { name: /^Weekly shop/ }).tap();
    await expect(page.getByRole("dialog")).toContainText("Weekly shop");
    await closeDialog(page);
    await page
      .getByTestId("templates-scheduled")
      .getByRole("button", { name: /^Rent/ })
      .tap();
    await expect(page).toHaveURL(/\/schedules\?view=list&schedule=\d+/);
  });

  await test.step("Currencies: the rate on the card, Update in the Filters slot", async () => {
    await page.goto("/currencies");
    const list = page.getByTestId("currencies-phone");
    await expect(list.getByRole("button", { name: /^Euro/ })).toContainText(
      "base currency",
    );
    const usd = list.getByRole("button", { name: /^US Dollar/ });
    await expect(usd).toContainText(/= 0[,.]8800/);
    await expect(usd).toContainText("no account uses it");
    await noSideways(page);
    await bar(page)
      .getByRole("button", { name: /Add currency/ })
      .tap();
    await expect(
      page.getByRole("dialog", { name: "New currency" }),
    ).toBeVisible();
    await closeDialog(page);
    await usd.tap();
    await expect(page.getByRole("dialog")).toContainText("US Dollar");
    await closeDialog(page);
    // Update asks the ECB for rates. What the ECB answers is not this test's
    // business, only that the bar's Update asks and says what came back: the
    // answer is the server's own shape, with no network behind it.
    await page.route("**/currencies/refresh", (route) =>
      route.fulfill({
        json: { date: day(-1), updated: ["USD"], unsupported: [] },
      }),
    );
    await bar(page)
      .getByRole("button", { name: /Update rates now/ })
      .tap();
    await expect(page.getByText("Rates updated (1 currencies)")).toBeVisible();
    await page.unroute("**/currencies/refresh");
  });

  await test.step("Import: statements first, Choose a file in the middle", async () => {
    await page.goto("/settings/wallet/import");
    const tabs = page.getByRole("tab");
    await expect(tabs.first()).toHaveAccessibleName(/^Bank \/ CSV/);
    await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
    await expect(
      bar(page).getByRole("button", { name: "Find a setting" }),
    ).toBeVisible();
    await expect(page.getByTestId("import-rules")).toContainText(
      "2 rules run on import and bank sync.",
    );
    const panel = page.getByRole("tabpanel");
    await panel.getByRole("combobox", { name: "Format" }).tap();
    await page.getByRole("option", { name: "Generic CSV" }).tap();
    await panel.getByRole("combobox", { name: "Target account" }).tap();
    await page.getByRole("option", { name: "Checking" }).tap();
    await noSideways(page);
    const memo = `Text ${Date.now()}`;
    const chooser = page.waitForEvent("filechooser");
    await bar(page)
      .getByRole("button", { name: /Choose a file/ })
      .tap();
    await (
      await chooser
    ).setFiles({
      name: "bank.csv",
      mimeType: "text/plain",
      buffer: Buffer.from(
        `Date,${memo},Amount\n${day(-1)},Corner bakery with a rather long name,-3.50\n${day(-2)},Salary,2450.00\n`,
      ),
    });
    await panel.getByRole("button", { name: "Next" }).tap();
    for (const [column, field] of [
      ["Date", "Date"],
      ["Amount", "Amount"],
      [memo, "Payee"],
    ] as const) {
      await panel.getByRole("combobox", { name: `Field for ${column}` }).tap();
      await page.getByRole("option", { name: field, exact: true }).tap();
    }
    // Past the source step there is no file to pick.
    await expect(
      bar(page).getByRole("button", { name: /Choose a file/ }),
    ).toHaveCount(0);
    await noSideways(page);
    await panel.getByRole("button", { name: "Preview" }).tap();
    const review = page.getByTestId("import-review");
    await expect(
      review.getByRole("checkbox", {
        name: "Corner bakery with a rather long name",
      }),
    ).toBeChecked();
    await noSideways(page);
    await panel.getByRole("button", { name: /^Import 2/ }).tap();
    await expect(page.getByText("Created 2 transactions.")).toBeVisible();
  });
});
