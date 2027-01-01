import { type Page, expect, test } from "@playwright/test";

// Accounts, Review, Schedules and Bills on a phone (#923, the #824 mockup):
// each page opens on its key figures, then its rows as two-line cards; no
// list scrolls sideways at 390 or 320px; the bar's Filters slot and middle
// button hold each page's own. Named "zvd-" so it runs after the main
// journey, whose admin it reuses; it also sets itself up.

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
        title: `Phone lists ${Date.now()}`,
        baseCurrency: "EUR",
      });
      localStorage.setItem("cb.currentWalletId", String(w.id));
      const base = `/api/v1/wallets/${w.id}`;
      const checking = await call("POST", `${base}/accounts`, {
        name: "Checking",
        type: "bank",
        institution: "Demo Bank",
        initialBalance: 481237,
      });
      const card = await call("POST", `${base}/accounts`, {
        name: "Credit card",
        type: "creditcard",
      });
      await call("POST", `${base}/accounts`, {
        name: "Cash",
        type: "cash",
        initialBalance: 6320,
      });
      const books = await call("POST", `${base}/categories`, { name: "Books" });
      const shop = await call("POST", `${base}/payees`, { name: "Bookshop" });
      // Three filed before: the history proposes Books for the next one.
      for (const date of [d.m60, d.m40, d.m20])
        await call("POST", `${base}/transactions`, {
          accountId: card.id,
          date,
          amount: -1500,
          payeeId: shop.id,
          categoryId: books.id,
        });
      await call("POST", `${base}/import/commit`, {
        accountId: card.id,
        rows: [
          {
            date: d.today,
            amount: -2390,
            memo: `BOOKSHOP AMZN MKTP ${Date.now()}`,
            paymentMode: 6,
            importRef: `e2e-phone-lists:${Date.now()}`,
          },
        ],
      });
      const schedule = async (
        name: string,
        payee: string,
        accountId: number,
        amount: number,
        nextDue: string,
        autoPost: boolean,
      ) => {
        const p = await call("POST", `${base}/payees`, { name: payee });
        const tpl = await call("POST", `${base}/templates`, {
          name,
          accountId,
          amount,
          payeeId: p.id,
        });
        return call("POST", `${base}/schedules`, {
          templateId: tpl.id,
          unit: "month",
          everyN: 1,
          nextDue,
          autoPost,
        });
      };
      await schedule(
        "Energy",
        "Energy supplier",
        checking.id,
        -7800,
        d.m3,
        false,
      );
      await schedule(
        "Streaming",
        "Streaming service",
        card.id,
        -1299,
        d.p2,
        true,
      );
      await schedule("Salary", "Employer", checking.id, 245000, d.today, false);
      return { card: card.id as number };
    },
    {
      H,
      d: {
        today: day(0),
        m60: day(-60),
        m40: day(-40),
        m20: day(-20),
        m3: day(-3),
        p2: day(2),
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
    expect(await sideways(page), `at ${width}px`).toEqual({
      doc: 0,
      lists: [],
    });
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

/** Wholly inside the first screen, above the bottom bar. */
async function onFirstScreen(
  page: Page,
  selector: ReturnType<Page["locator"]>,
) {
  const box = (await selector.boundingBox())!;
  const bar = (await page.locator("[data-phone-bar]").boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
}

const bar = (page: Page) =>
  page.getByRole("navigation", { name: "Page actions" });

test("Accounts, Review, Schedules and Bills on a phone", async ({ page }) => {
  const { card } = await seed(page);

  await test.step("Accounts: the totals first, then a card with a band per type", async () => {
    await page.goto("/accounts");
    const strip = page.getByTestId("kpi-strip");
    await expect(page.getByTestId("accounts-today")).toHaveText(/4\D?806\D67/);
    await onFirstScreen(page, strip);
    const lead = await page
      .getByTestId("accounts-today")
      .evaluate(
        (el) =>
          `${parseFloat(getComputedStyle(el).fontSize)}/${getComputedStyle(el).fontWeight}`,
      );
    expect(lead).toBe("28/600");
    await expect(strip).toContainText("Reconciled");
    await expect(strip).toContainText("Future");
    await expect(page.getByTestId("accounts-group-creditcard")).toBeVisible();
    await expect(page.getByTestId("account-row")).toHaveCount(3);
    await expect(page.getByTestId("accounts-total")).toContainText(
      "Total · 3 accounts",
    );
    const row = page.getByTestId("account-row").filter({ hasText: "Checking" });
    expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(60);
    await expect(row).toContainText("Demo Bank");
    await noSideways(page);
  });

  await test.step("Accounts: Transfer in the Filters slot, Add account in the middle", async () => {
    await bar(page).getByRole("button", { name: "Transfer" }).tap();
    // The add panel, already on Transfer, between two different accounts.
    const panel = page.getByRole("dialog", { name: "New transaction" });
    await expect(
      panel.getByRole("radio", { name: "Transfer", exact: true }),
    ).toBeChecked();
    const from = panel.getByRole("combobox", { name: "From account" });
    const to = panel.getByRole("combobox", { name: "To account" });
    await expect(from).not.toHaveValue("");
    await expect(to).not.toHaveValue("");
    expect(await to.inputValue()).not.toBe(await from.inputValue());
    // Nothing typed yet, so it closes without asking.
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await bar(page)
      .getByRole("button", { name: /Add account/ })
      .tap();
    await expect(
      page.getByRole("dialog", { name: "New account" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    // A card opens its register.
    await page
      .getByTestId("account-row")
      .filter({ hasText: "Credit card" })
      .getByRole("button", { name: /^Credit card/ })
      .tap();
    await expect(page).toHaveURL(
      new RegExp(`/transactions\\?account=${card}$`),
    );
  });

  // The history proposes; the AI is switched on for this, then back as it was.
  const before = await page.evaluate(async (H) => {
    const r = await fetch("/api/v1/ai/settings", { headers: H });
    return r.json();
  }, H);
  await page.evaluate(
    async ({ H, before }) => {
      await fetch("/api/v1/ai/settings", {
        method: "PUT",
        headers: H,
        body: JSON.stringify({
          enabled: true,
          baseUrl: "https://ai.example.invalid/v1",
          model: "test-model",
          apiKey: "e2e-test-key",
          features: { ...before.features, suggest: true },
        }),
      });
    },
    { H, before },
  );
  try {
    await test.step("Review: the count first, then a card per row", async () => {
      await page.goto("/review");
      const title = page.getByRole("heading", { name: "Needs a category (1)" });
      await expect(title).toBeVisible();
      await onFirstScreen(page, title);
      const row = page.getByTestId("needs-category-row");
      await expect(row).toHaveCount(1);
      await expect(row).toContainText("Credit card · From bank");
      await expect(row).toContainText("-23.90");
      await onFirstScreen(
        page,
        row.getByRole("combobox", { name: "Category" }),
      );
      expect(
        (await row.getByRole("combobox", { name: "Category" }).boundingBox())!
          .height,
      ).toBeGreaterThanOrEqual(44);
      await noSideways(page);
    });

    await test.step("Review: Account in the Filters slot", async () => {
      await bar(page).getByRole("button", { name: "Account" }).tap();
      const sheet = page.getByRole("dialog", { name: "Account" });
      await expect(
        sheet.getByRole("button", { name: "All accounts" }),
      ).toHaveAttribute("aria-pressed", "true");
      await sheet.getByRole("button", { name: "Checking" }).tap();
      await expect(page).toHaveURL(/\/review\?account=\d+/);
      await expect(page.getByTestId("needs-category-row")).toHaveCount(0);
      await expect(
        bar(page).getByRole("button", { name: "Account, 1" }),
      ).toBeVisible();
      await bar(page).getByRole("button", { name: "Account, 1" }).tap();
      await page
        .getByRole("dialog", { name: "Account" })
        .getByRole("button", { name: "All accounts" })
        .tap();
      await expect(page.getByTestId("needs-category-row")).toHaveCount(1);
    });

    await test.step("Review: Propose categories in the middle fills the row", async () => {
      await bar(page)
        .getByRole("button", { name: /Propose categories/ })
        .tap();
      await expect(page.getByText(/1 from history/)).toBeVisible();
      // Asking again would replace what the reader changed: the middle is Add again.
      await expect(
        bar(page).getByRole("button", { name: /Propose categories/ }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("combobox", { name: "Category" }),
      ).toHaveValue("Books");
      await page.getByRole("button", { name: "Confirm 1" }).tap();
      await expect(page.getByTestId("review-done")).toBeVisible();
    });
  } finally {
    await page.evaluate(
      async ({ H, before }) => {
        await fetch("/api/v1/ai/settings", {
          method: "PUT",
          headers: H,
          body: JSON.stringify({
            enabled: before.enabled,
            baseUrl: before.baseUrl,
            model: before.model,
            ...(before.hasKey ? {} : { apiKey: "" }),
            features: before.features,
          }),
        });
      },
      { H, before },
    );
  }

  await test.step("Schedules: what is due first, then the month and its cards", async () => {
    await page.goto("/schedules");
    const strip = page.getByTestId("kpi-strip");
    await expect(page.getByTestId("schedules-to-pay")).not.toHaveText("");
    await onFirstScreen(page, strip);
    // The figures are of this month, and three days ago can be in the last one.
    if (now.getDate() > 3) await expect(strip).toContainText("Overdue");
    await expect(strip).toContainText("Coming in");
    await expect(page.getByRole("tab", { name: "Calendar" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const needs = page.getByTestId("schedules-needs-you");
    const register = needs.getByRole("button", { name: "Register" }).first();
    await expect(register).toBeVisible();
    expect((await register.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    // One filled Register; the next ones outlined.
    await expect(
      needs.getByRole("button", { name: "Register" }).nth(1),
    ).toHaveAttribute("data-variant", "outline");
    // A day of the month says its date and what stands on it.
    await expect(
      page.getByTestId("schedules-calendar").locator(`[data-date="${day(0)}"]`),
    ).toContainText(/Salary, /);
    await expect(page.getByTestId("schedules-calendar")).toBeVisible();
    await noSideways(page);
    // A card of the month opens its occurrence.
    await page.getByTestId("schedules-month").getByRole("button").first().tap();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  await test.step("Schedules: All / Out / In in the Filters slot, New schedule in the middle", async () => {
    await bar(page).getByRole("button", { name: "Filters" }).tap();
    await page
      .getByRole("dialog", { name: "Filters" })
      .getByRole("button", { name: "Out" })
      .tap();
    await expect(page).toHaveURL(/flow=out/);
    await expect(
      bar(page).getByRole("button", { name: "Filters, 1" }),
    ).toBeVisible();
    const month = page.getByTestId("schedules-month");
    await expect(month.getByRole("button", { name: /Employer/ })).toHaveCount(
      0,
    );
    // The filter reaches the figures and Needs you too.
    await expect(page.getByTestId("kpi-strip")).not.toContainText("Coming in");
    await expect(page.getByTestId("schedules-needs-you")).not.toContainText(
      "Employer",
    );
    await bar(page).getByRole("button", { name: "Filters, 1" }).tap();
    await page
      .getByRole("dialog", { name: "Filters" })
      .getByRole("button", { name: "All" })
      .tap();
    await expect(month.getByRole("button", { name: /Employer/ })).toBeVisible();
    await bar(page)
      .getByRole("button", { name: /New schedule/ })
      .tap();
    await expect(
      page.getByRole("dialog", { name: "New schedule" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
  });

  await test.step("All schedules: the yearly totals, then a card per schedule", async () => {
    await page.getByRole("tab", { name: "All schedules" }).tap();
    await expect(page).toHaveURL(/view=list/);
    const strip = page.getByTestId("kpi-strip");
    await expect(strip).toContainText("Out per year");
    await onFirstScreen(page, strip);
    const list = page.getByTestId("schedules-list");
    await expect(
      list.getByRole("button", { name: /Energy supplier/ }),
    ).toContainText("Overdue");
    await noSideways(page);
    await list.getByRole("button", { name: /Employer/ }).tap();
    await expect(
      page.getByRole("dialog", { name: "Edit schedule" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
  });

  await test.step("Bills lands on the calendar", async () => {
    await page.goto("/bills");
    await expect(page).toHaveURL(/\/schedules$/);
    await expect(page.getByRole("tab", { name: "Calendar" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("schedules-needs-you")).toBeVisible();
  });

  await test.step("the desktop keeps its own pages", async () => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/accounts");
    await expect(page.getByTestId("accounts-table")).toBeVisible();
    await expect(page.getByTestId("kpi-strip")).toHaveCount(0);
    await page.goto("/schedules");
    await expect(page.getByRole("tab", { name: "Calendar" })).toHaveCount(0);
  });
});
