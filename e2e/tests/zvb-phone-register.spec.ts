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
    await expect(page.getByRole("menu")).toHaveCount(0);
  });

  await test.step("a finger held on a row opens its menu; the next tap opens the row", async () => {
    const box = (await long.boundingBox())!;
    const at = {
      x: Math.round(box.x + box.width / 2),
      y: Math.round(box.y + box.height / 2),
    };
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [at],
    });
    // The menu opens while the finger is still down, and stays once it lifts.
    const duplicate = page.getByRole("menuitem", { name: "Duplicate" });
    await expect(duplicate).toBeVisible();
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await expect(duplicate).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await long.tap();
    const form = page.locator(".txnFormContent").first();
    await expect(form).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(form).toBeHidden();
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

test("a phone's register loads its pages as it scrolls and lands on a row", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  // More than two pages of 200: row 450 is the newest, row 001 the oldest.
  const ids = await page.evaluate(async (H) => {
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
    const w = await call("POST", "/api/v1/wallets", {
      title: `Phone paged ${Date.now()}`,
      baseCurrency: "EUR",
    });
    localStorage.setItem("cb.currentWalletId", String(w.id));
    const base = `/api/v1/wallets/${w.id}`;
    const a = await call("POST", `${base}/accounts`, {
      name: "Current",
      type: "bank",
    });
    const day = (n: number) =>
      new Date(Date.UTC(2024, 0, 1) + n * 86_400_000)
        .toISOString()
        .slice(0, 10);
    let landOn = 0;
    for (let n = 1; n <= 450; n += 25) {
      const made = await Promise.all(
        Array.from({ length: Math.min(25, 450 - n + 1) }, (_, k) =>
          call("POST", `${base}/transactions`, {
            accountId: a.id,
            date: day(n + k),
            amount: -100,
            memo: `Paged row ${String(n + k).padStart(3, "0")}`,
          }),
        ),
      );
      for (const r of made) if (r.memo === "Paged row 100") landOn = r.id;
    }
    return { account: a.id as number, landOn };
  }, H);

  const cards = page.locator("[data-row-id]");
  await page.goto(`/transactions?account=${ids.account}`);
  await expect(cards.first()).toContainText("Paged row 450");

  await test.step("scrolled to the end, every card has arrived", async () => {
    // Each scroll to the end asks for the pages there, which make the page
    // taller: scroll again until the oldest row is the one at the end.
    const oldest = page.getByText("Paged row 001");
    await expect
      .poll(async () => {
        await page.evaluate(() =>
          window.scrollTo(0, document.documentElement.scrollHeight),
        );
        if ((await oldest.count()) === 0) return false;
        return oldest.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return r.top >= 0 && r.bottom <= window.innerHeight;
        });
      })
      .toBe(true);
    await expect(oldest).toBeInViewport();
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  });

  await test.step("a link to a row on a page not loaded lands on it", async () => {
    await page.goto(`/transactions?account=${ids.account}&txn=${ids.landOn}`);
    const landed = page.locator("[data-row-id][data-landed]");
    await expect(landed).toContainText("Paged row 100");
    await expect(landed).toBeInViewport();
    // Centred again once it and its neighbours have their real heights.
    await expect
      .poll(async () => {
        const b = (await landed.boundingBox())!;
        return Math.abs(b.y + b.height / 2 - 844 / 2);
      })
      .toBeLessThan(60);
  });
});

test("an empty account on a phone offers its first transaction", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const account = await page.evaluate(async (H) => {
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
    const w = await call("POST", "/api/v1/wallets", {
      title: `Phone empty ${Date.now()}`,
      baseCurrency: "EUR",
    });
    localStorage.setItem("cb.currentWalletId", String(w.id));
    const a = await call("POST", `/api/v1/wallets/${w.id}/accounts`, {
      name: "Savings",
      type: "bank",
    });
    return a.id as number;
  }, H);

  await page.goto(`/transactions?account=${account}`);
  await expect(
    page.getByText("No transactions in this account yet."),
  ).toBeVisible();
  await page
    .getByRole("main")
    .getByRole("button", { name: "Add transaction" })
    .click();
  await expect(page.locator(".txnFormContent").first()).toBeVisible();
});

test("a phone's header points at what the account has to review", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const account = await page.evaluate(async (H) => {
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
    const w = await call("POST", "/api/v1/wallets", {
      title: `Phone review ${Date.now()}`,
      baseCurrency: "EUR",
    });
    localStorage.setItem("cb.currentWalletId", String(w.id));
    const base = `/api/v1/wallets/${w.id}`;
    const a = await call("POST", `${base}/accounts`, {
      name: "Joint current account at the cooperative bank",
      type: "bank",
    });
    // An imported row with no category is one to review.
    await call("POST", `${base}/import/commit`, {
      accountId: a.id,
      rows: [
        {
          date: "2026-03-10",
          amount: -1890,
          memo: "CARD PAYMENT CITY GYM",
          importRef: `e2e-phone-review:${Date.now()}`,
        },
      ],
    });
    return a.id as number;
  }, H);

  await page.goto(`/transactions?account=${account}`);
  const review = page.getByRole("link", { name: "1 to review" });
  await expect(review).toBeVisible();
  const box = (await review.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  await page.setViewportSize({ width: 320, height: 700 });
  await expect(review).toBeVisible();
  const at320 = (await review.boundingBox())!;
  expect(at320.x + at320.width).toBeLessThanOrEqual(320);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  await review.click();
  await expect(page).toHaveURL(/\/review\?account=/);
});
