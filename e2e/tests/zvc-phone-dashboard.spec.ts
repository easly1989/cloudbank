import { type Page, expect, test } from "@playwright/test";

// The dashboard on a phone (#922, "Dashboard A" of the #824 mockup): the KPI
// strip first, its lead figure across at 28px and the others paired at 22px;
// then the things to look at, each one tap from where it is dealt with; then
// the latest transactions and what is scheduled next as two-line cards. The
// bar's Filters slot holds Review with its count. Named "zvc-" so it runs
// after the main journey, whose admin it reuses; it also sets itself up.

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
const today = civil(now);
const lastWeek = civil(
  new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7),
);
const nextWeek = civil(
  new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7),
);

async function seed(page: Page) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  return page.evaluate(
    async ({ H, today, lastWeek, nextWeek }) => {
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
        title: `Phone dashboard ${Date.now()}`,
        baseCurrency: "EUR",
      });
      localStorage.setItem("cb.currentWalletId", String(w.id));
      const base = `/api/v1/wallets/${w.id}`;
      const checking = await call("POST", `${base}/accounts`, {
        name: "Checking",
        type: "bank",
        initialBalance: 500000,
      });
      const card = await call("POST", `${base}/accounts`, {
        name: "Credit card",
        type: "creditcard",
      });
      const food = await call("POST", `${base}/categories`, {
        name: "Groceries",
      });
      await call("PUT", `${base}/budgets/${food.id}`, {
        mode: "same",
        same: -3000,
      });
      const shop = await call("POST", `${base}/payees`, {
        name: "Supermarket",
      });
      await call("POST", `${base}/transactions`, {
        accountId: checking.id,
        date: today,
        amount: -6418,
        payeeId: shop.id,
        categoryId: food.id,
      });
      // Imported with no category: Review has one row waiting.
      await call("POST", `${base}/import/commit`, {
        accountId: card.id,
        rows: [
          {
            date: today,
            amount: -2390,
            memo: "Bookshop",
            paymentMode: 6,
            importRef: `e2e-phone-dashboard:${Date.now()}`,
          },
        ],
      });
      // A bill a week late, in the card's account; another next week.
      const energy = await call("POST", `${base}/payees`, {
        name: "Energy supplier",
      });
      const late = await call("POST", `${base}/templates`, {
        name: "Energy",
        accountId: card.id,
        amount: -7800,
        payeeId: energy.id,
      });
      await call("POST", `${base}/schedules`, {
        templateId: late.id,
        unit: "month",
        everyN: 1,
        nextDue: lastWeek,
        autoPost: false,
      });
      const stream = await call("POST", `${base}/payees`, {
        name: "Streaming service",
      });
      const soon = await call("POST", `${base}/templates`, {
        name: "Streaming",
        accountId: card.id,
        amount: -1299,
        payeeId: stream.id,
      });
      await call("POST", `${base}/schedules`, {
        templateId: soon.id,
        unit: "month",
        everyN: 1,
        nextDue: nextWeek,
        autoPost: true,
      });
      return { card: card.id as number };
    },
    { H, today, lastWeek, nextWeek },
  );
}

/**
 * The strip's cells as drawn, each figure given a real balance's length for
 * the measuring and its own text back after: React owns those nodes.
 */
const measure = (page: Page) =>
  page.getByTestId("kpi-strip").evaluate((strip) => {
    const px = (v: string) => Math.round(parseFloat(v));
    const cells = Array.from(
      strip.firstElementChild!.children,
    ) as HTMLElement[];
    return {
      width: Math.round(strip.getBoundingClientRect().width),
      cells: cells.map((c) => {
        const value = c.children[1] as HTMLElement;
        const own = value.firstChild!;
        const probe = document.createTextNode("14.560,18 €");
        value.replaceChild(probe, own);
        const cs = getComputedStyle(value);
        const box = c.getBoundingClientRect();
        const drawn = {
          width: Math.round(box.width),
          top: Math.round(box.top),
          value: `${px(cs.fontSize)}/${cs.fontWeight}`,
          lines: Math.round(
            value.getBoundingClientRect().height / parseFloat(cs.lineHeight),
          ),
          clipped: value.scrollWidth > value.clientWidth,
        };
        value.replaceChild(own, probe);
        return drawn;
      }),
    };
  });

const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

test("the dashboard on a phone: strip, things to look at, cards", async ({
  page,
}) => {
  const { card } = await seed(page);
  await page.goto("/");
  const dash = page.getByTestId("base-dashboard");
  await expect(dash).toHaveAttribute("data-phone", "true");
  await expect(page.getByTestId("base-balance")).not.toHaveText("—");

  await test.step("the strip: the lead across at 28px, the rest paired at 22px", async () => {
    const m = await measure(page);
    expect(m.cells).toHaveLength(4);
    expect(m.cells[0].width).toBeGreaterThan(m.width - 4);
    expect(m.cells[0].value).toBe("28/600");
    expect(m.cells[1].top).toBe(m.cells[2].top);
    expect(m.cells[1].top).toBeGreaterThan(m.cells[0].top);
    // An odd last one goes across.
    expect(m.cells[3].width).toBeGreaterThan(m.width - 4);
    for (const c of m.cells.slice(1)) expect(c.value).toBe("22/500");
    for (const c of m.cells) {
      expect(c.lines).toBe(1);
      expect(c.clipped).toBe(false);
    }
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    const strip = page.getByTestId("kpi-strip");
    expect(
      await strip.evaluate((s) => getComputedStyle(s).borderTopLeftRadius),
    ).toBe("8px");
    // The balance's label opens its accounts: a 44px target, inside its cell.
    const trigger = strip.getByRole("button", { name: /Balance today/ });
    const hit = await trigger.evaluate((b) => {
      const after = getComputedStyle(b, "::after");
      const box = b.getBoundingClientRect();
      const cell = b.closest("dl > div")!.getBoundingClientRect();
      const top = box.top + parseFloat(after.top);
      const height = parseFloat(after.height);
      return {
        height,
        inside: top >= cell.top && top + height <= cell.bottom,
      };
    });
    expect(hit.height).toBeGreaterThanOrEqual(44);
    expect(hit.inside).toBe(true);
  });

  await test.step("at 320px every figure still fits, one to a row", async () => {
    await page.setViewportSize({ width: 320, height: 700 });
    const m = await measure(page);
    for (const c of m.cells) {
      expect(c.width).toBeGreaterThan(m.width - 4);
      expect(c.lines).toBe(1);
      expect(c.clipped).toBe(false);
    }
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
  });

  const attention = page.getByTestId("base-attention");
  await test.step("the things to look at, with the bill named", async () => {
    await expect(attention.getByRole("heading", { level: 2 })).toHaveText(
      "3 things to look at",
    );
    // The line starts with a capital where it starts with words.
    const bill = attention
      .locator("li")
      .filter({ hasText: /overdue bill: Energy/i });
    await expect(bill).toHaveCount(1);
    expect(
      await bill
        .locator("[data-capital]")
        .evaluate((el) => getComputedStyle(el, "::first-letter").textTransform),
    ).toBe("uppercase");
    await expect(attention).toContainText("1 transaction has no category");
    await expect(attention).toContainText(
      "1 category is over budget this month",
    );
  });

  await test.step("one tap to Review, Budget and the bill's register", async () => {
    await attention.locator('[data-attention-action="needsCategory"]').tap();
    await expect(page).toHaveURL(/\/review/);
    await page.goBack();
    await attention.locator('[data-attention-action="overBudget"]').tap();
    await expect(page).toHaveURL(/\/budget/);
    await page.goBack();
    const bill = attention.locator('[data-attention-action="overdueBills"]');
    await expect(bill).toHaveText("Register");
    await bill.tap();
    await expect(page).toHaveURL(
      new RegExp(`/transactions\\?account=${card}$`),
    );
    await page.goBack();
  });

  await test.step("latest and upcoming as two-line cards", async () => {
    const latest = page.getByTestId("base-latest");
    const books = latest.getByRole("link", { name: /Bookshop/ });
    await expect(books).toContainText("-23.90");
    // After the date, in whatever format the user picked.
    await expect(books).toContainText(" · Credit card · Needs a category");
    await expect(books).toHaveAttribute(
      "href",
      /\/transactions\?account=\d+&txn=\d+/,
    );
    const upcoming = page.getByTestId("base-upcoming");
    const energy = upcoming.getByRole("link", { name: /Energy supplier/ });
    await expect(energy).toContainText(
      /^Energy supplier.*overdue · .+ · Credit card$/,
    );
    // A card opens its schedule's sheet.
    await expect(energy).toHaveAttribute("href", /^\/schedules\?schedule=\d+$/);
    await expect(
      upcoming.getByRole("link", { name: /Streaming service/ }),
    ).toContainText(" · Credit card · registers itself");
    // The desktop's other sections are not on the phone.
    await expect(page.getByTestId("base-accounts")).toHaveCount(0);
  });

  await test.step("the bar: Review with its count, Add transaction in the middle", async () => {
    const bar = page.getByRole("navigation", { name: "Page actions" });
    const review = bar.getByRole("link", { name: "Review, 1" });
    await expect(review).toHaveAttribute("href", "/review");
    await expect(
      bar.getByRole("button", { name: /Add transaction/ }),
    ).toBeVisible();
    await review.tap();
    await expect(page).toHaveURL(/\/review$/);
  });

  await test.step("the desktop keeps its own dashboard", async () => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await expect(page.getByTestId("base-dashboard")).not.toHaveAttribute(
      "data-phone",
    );
  });
});
