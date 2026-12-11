import { expect, test } from "@playwright/test";

// The register on a phone (#921, variant AB of the #824 mockup): two-line
// cards under a header per day, nothing to scroll sideways, a row opens with a
// tap, and the Filters slot opens the filters as a sheet with the count on its
// button. Named "zvb-" so it runs after the main journey, whose admin it reuses.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});

const LONG_MEMO =
  "POS 08/12 SUPERMERCATO VIA ROMA 12 MILANO CARTA ****4411 CONTACTLESS";

test("a phone's register: cards by day, a row opens, the sheet filters", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const accountId = await page.evaluate(
    async ({ H, LONG_MEMO }) => {
      const call = async (method: string, url: string, body?: unknown) => {
        const r = await fetch(url, {
          method,
          headers: H,
          body: body ? JSON.stringify(body) : undefined,
        });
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
        title: `Phone register ${Date.now()}`,
        baseCurrency: "EUR",
      });
      localStorage.setItem("cb.currentWalletId", String(w.id));
      const base = `/api/v1/wallets/${w.id}`;
      const acc = await call("POST", `${base}/accounts`, {
        name: "Checking",
        type: "checking",
      });
      const groceries = await call("POST", `${base}/categories`, {
        name: "Groceries",
      });
      const shop = await call("POST", `${base}/payees`, {
        name: "Supermarket",
      });
      const row = (date: string, amount: number, memo: string, status = 0) =>
        call("POST", `${base}/transactions`, {
          accountId: acc.id,
          date,
          amount,
          memo,
          status,
          payeeId: shop.id,
          categoryId: groceries.id,
        });
      await row("2026-03-02", -7125, LONG_MEMO);
      await row("2026-03-02", -1840, "Weekly shop", 1);
      await row("2026-03-01", -5862, "Corner shop", 1);
      return acc.id as number;
    },
    { H, LONG_MEMO },
  );

  await page.goto(`/transactions?account=${accountId}`);
  const bar = page.getByRole("navigation", { name: "Page actions" });
  const cards = page.locator("[data-row-id]");
  const long = cards.filter({ hasText: "POS 08/12" });
  await expect(cards).toHaveCount(3);

  await test.step("two lines a row, under a header per day", async () => {
    await expect(
      page.getByRole("heading", { level: 2, name: /2026-03-02/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: /2026-03-01/ }),
    ).toBeVisible();
    // Payee and amount, then the date, the category and the memo, cut to
    // two lines but never away.
    for (const text of ["Supermarket", "-71.25", "2026-03-02", "Groceries"])
      await expect(long).toContainText(text);
  });

  await test.step("nothing scrolls sideways, at 390 or 320", async () => {
    const overflow = () =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
    expect(await overflow()).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 320, height: 700 });
    await expect(long).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);
    const amount = await long.getByText("-71.25 €").boundingBox();
    expect(amount!.x + amount!.width).toBeLessThanOrEqual(320);
    await page.setViewportSize({ width: 390, height: 844 });
  });

  await test.step("a tap opens the row in the entry sheet", async () => {
    await long.click();
    const form = page.locator(".txnFormContent").first();
    await expect(form).toBeVisible();
    await expect(form.getByRole("textbox", { name: /Memo/ })).toHaveValue(
      LONG_MEMO,
    );
    await page.keyboard.press("Escape");
    await expect(form).toBeHidden();
  });

  await test.step("a right click (a long press) opens the row's menu", async () => {
    await cards.nth(1).click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Duplicate" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
  });

  await test.step("the Filters sheet filters, with the count on its button", async () => {
    await bar.getByRole("button", { name: "Filters" }).click();
    const sheet = page.getByRole("dialog", { name: "Filters" });
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "Cleared" }).click();
    await expect(
      sheet.getByRole("button", { name: "Cleared" }),
    ).toHaveAttribute("aria-pressed", "true");
    await sheet.getByRole("button", { name: "Show 2 transactions" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(cards).toHaveCount(2);
    await expect(page.getByText(LONG_MEMO)).toHaveCount(0);
    await expect(bar.getByRole("button", { name: "Filters, 1" })).toBeVisible();
    // The filter that is on shows under the balances, and goes with a tap.
    await page
      .getByTestId("filter-chips")
      .getByRole("button", { name: /^Remove the/ })
      .click();
    await expect(cards).toHaveCount(3);
  });

  await test.step("Search opens the sheet on its search field", async () => {
    await bar.getByRole("button", { name: "Search the register" }).click();
    const sheet = page.getByRole("dialog", { name: "Filters" });
    await expect(
      sheet.getByRole("searchbox", { name: "Search" }),
    ).toBeFocused();
    await page.keyboard.type("Corner");
    await page.keyboard.press("Enter");
    await sheet.getByRole("button", { name: "Show 1 transaction" }).click();
    await expect(cards).toHaveCount(1);
    await page
      .getByTestId("filter-chips")
      .getByRole("button", { name: /^Remove the/ })
      .click();
    await expect(cards).toHaveCount(3);
  });

  await test.step("More holds Columns and Select rows; picking rows shows the bar", async () => {
    await bar.getByRole("button", { name: "More" }).click();
    const more = page.getByRole("dialog", { name: "More" });
    for (const name of ["Reconcile", "Transfer", "Columns", "Select rows"])
      await expect(more.getByRole("button", { name })).toBeVisible();
    await expect(more.getByRole("link", { name: "Import" })).toBeVisible();
    await more.getByRole("button", { name: "Select rows" }).click();
    await expect(more).toBeHidden();
    await cards.nth(2).click();
    await expect(cards.nth(2)).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("1 selected")).toBeVisible();
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(page.getByText("1 selected")).toHaveCount(0);
    await expect(cards.nth(2)).not.toHaveAttribute("aria-pressed", /.*/);
  });
});
