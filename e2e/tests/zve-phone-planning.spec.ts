import { type Page, expect, test } from "@playwright/test";

// Budget, Goals, Reports, AI insights and Vehicles on a phone (#924, the #824
// mockup): each page opens on its key figures, its rows are cards that fit
// the width at 390 and 320px, and the bar's middle button and Filters slot
// hold each page's own. Named "zve-" so it runs after the main journey, whose
// admin it reuses; it also sets itself up.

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
const monthDay = (months: number, d: number) =>
  civil(new Date(now.getFullYear(), now.getMonth() + months, d));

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
        title: `Phone planning ${Date.now()}`,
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
      const dining = await cat("Dining", food.id);
      const groceries = await cat("Groceries");
      const health = await cat("Health");
      const salary = await cat("Salary", undefined, true);
      const budget = (id: number, same: number) =>
        call("PUT", `${base}/budgets/${id}`, { mode: "same", same });
      await budget(groceries.id, -38000);
      await budget(dining.id, -5000);
      await budget(salary.id, 245000);
      const txn = (
        date: string,
        amount: number,
        categoryId: number,
        extra: Record<string, unknown> = {},
      ) =>
        call("POST", `${base}/transactions`, {
          accountId: checking.id,
          date,
          amount,
          categoryId,
          ...extra,
        });
      await txn(d.today, -21645, groceries.id);
      await txn(d.today, -8000, dining.id);
      await txn(d.today, -1840, health.id);
      // Last month, for the reports' comparison.
      await txn(d.lastMonth, -38075, groceries.id);
      await txn(d.lastMonth, -6200, dining.id);

      const goal = async (
        name: string,
        targetAmount: number,
        saved: number,
        extra: Record<string, unknown> = {},
      ) => {
        const g = await call("POST", `${base}/goals`, {
          name,
          targetAmount,
          note: "",
          ...extra,
        });
        if (saved)
          await call("POST", `${base}/goals/${g.id}/contributions`, {
            date: d.m20,
            amount: saved,
            note: "",
          });
        return g.id as number;
      };
      await goal("Summer trip", 180000, 50000, { targetDate: d.trip });
      await goal("Rainy-day fund", 500000, 160000);
      await goal("Concert tickets", 12000, 12000);
      const bike = await goal("New bike", 60000, 60000);
      await call("POST", `${base}/goals/${bike}/close`, { date: d.m3 });

      const car = await call("POST", `${base}/vehicles`, {
        name: "Family car",
        plate: "AB 123 CD",
        notes: "Petrol",
      });
      await call("POST", `${base}/vehicles`, {
        name: "Scooter",
        plate: "",
        notes: "",
      });
      for (const [date, amount, memo] of [
        // Before this month, whatever today is: the reports' month is food.
        [d.m65, -5400, "d=10000 v=30"],
        [d.m50, -5400, "d=10600 v=30"],
        [d.m35, -5580, "d=11200 v=31"],
      ] as [string, number, string][])
        await call("POST", `${base}/transactions`, {
          accountId: checking.id,
          date,
          amount,
          memo,
          vehicleId: car.id,
        });
      return { dining: dining.id as number, car: car.id as number };
    },
    {
      H,
      d: {
        today: day(0),
        lastMonth: monthDay(-1, 10),
        m3: day(-3),
        m20: day(-20),
        m35: day(-35),
        m50: day(-50),
        m65: day(-65),
        trip: monthDay(5, 1),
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
    // A chart redraws for the new width a moment after it changes.
    await expect
      .poll(() => sideways(page), { message: `at ${width}px` })
      .toEqual({ doc: 0, lists: [] });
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

/** "28/600": a figure's size and weight, as the mockup gives them. */
const face = (el: ReturnType<Page["locator"]>) =>
  el.evaluate(
    (e) =>
      `${parseFloat(getComputedStyle(e).fontSize)}/${getComputedStyle(e).fontWeight}`,
  );

const bar = (page: Page) =>
  page.getByRole("navigation", { name: "Page actions" });

test("Budget, Goals, Reports, AI insights and Vehicles on a phone", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { dining, car } = await seed(page);

  await test.step("Budget: the period, spent and left over the bar, then a card per line", async () => {
    await page.goto("/budget");
    await expect(page.getByTestId("budget-spent")).toHaveText(/296[,.]45/);
    await onFirstScreen(page, page.getByTestId("kpi-strip"));
    expect(await face(page.getByTestId("budget-spent"))).toBe("28/600");
    expect(await face(page.getByTestId("budget-left"))).toBe("22/500");
    // On the month's last day today's place in it says nothing: no label then.
    if (day(1).slice(0, 7) === day(0).slice(0, 7))
      await onFirstScreen(page, page.getByTestId("budget-pace-label"));
    const period = page.locator('[data-tour="budget-period"]');
    await expect(period.getByRole("button", { name: "Previous" })).toHaveCSS(
      "height",
      "44px",
    );
    // A line: its name and parent, what is over, spent of planned, the share.
    const row = page.getByTestId(`budget-row-${dining}`);
    await expect(row).toContainText("Dining");
    await expect(row).toContainText("Food");
    await expect(row).toContainText(/30[,.]00\s?€ over/);
    await expect(row).toContainText(/80[,.]00\s?€ of 50[,.]00\s?€/);
    await expect(row).toContainText("160%");
    // The accent only on a line near or past its plan: income stays grey.
    await expect(
      page.getByTestId("budget-table").locator("[data-over]").first(),
    ).toBeVisible();
    await expect(page.locator('[data-tone="calm"]').first()).toBeVisible();
    expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(60);
    // Planned income and the spending with no budget follow, in that order.
    const text = await page.locator("main").innerText();
    expect(text.indexOf("Expected income")).toBeLessThan(
      text.indexOf("Not in the budget"),
    );
    await noSideways(page);
    await row.getByRole("button", { name: /Dining/ }).tap();
    await expect(page.getByTestId("budget-sheet")).toContainText("Dining");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("budget-sheet")).toBeHidden();
  });

  await test.step("Budget: Add to budget in the middle, the export in More", async () => {
    await bar(page)
      .getByRole("button", { name: /Add to budget/ })
      .tap();
    await expect(page.getByTestId("budget-sheet")).toBeVisible();
    // The first Escape closes the category's open list, the second the sheet.
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("budget-sheet")).toBeHidden();
    await bar(page).getByRole("button", { name: "More" }).tap();
    await expect(
      page.getByRole("dialog", { name: "More" }).getByRole("button", {
        name: "Export CSV",
      }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
  });

  await test.step("Goals: what is still to go first, then a card per goal", async () => {
    await page.goto("/goals");
    await expect(page.getByTestId("goals-free")).not.toHaveText("—");
    const left = page.getByTestId("goals-left");
    await expect(left).toHaveText(/4[.,]?700[,.]00/);
    expect(await face(left)).toBe("28/600");
    expect(await face(page.getByTestId("goals-monthly"))).toBe("22/500");
    await onFirstScreen(page, page.getByTestId("kpi-strip"));
    await onFirstScreen(page, page.getByTestId(/^goal-row-/).first());
    const trip = page
      .getByTestId(/^goal-row-/)
      .filter({ hasText: "Summer trip" });
    await expect(trip).toContainText(/of 1[.,]?800[,.]00/);
    const putIn = trip.getByRole("button", { name: "Put in" });
    expect((await putIn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(
      page
        .getByTestId(/^goal-row-/)
        .filter({ hasText: "Concert tickets" })
        .getByRole("button", { name: "Close" }),
    ).toBeVisible();
    await noSideways(page);
    await putIn.tap();
    await expect(page.getByRole("dialog")).toContainText("Summer trip");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await trip.getByRole("button", { name: /Summer trip/ }).tap();
    await expect(page.getByRole("dialog")).toContainText("Summer trip");
    // The pace is the sheet's, off the card.
    await expect(page.getByTestId("goal-pace")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  await test.step("Goals: Add goal in the middle, the history from More", async () => {
    await bar(page)
      .getByRole("button", { name: /Add goal/ })
      .tap();
    await expect(page.getByRole("dialog", { name: "New goal" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await bar(page).getByRole("button", { name: "More" }).tap();
    await page
      .getByRole("dialog", { name: "More" })
      .getByRole("button", { name: /History/ })
      .tap();
    await expect(page.getByTestId("goals-history-fold")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(
      page.getByTestId(/^goal-row-/).filter({ hasText: "New bike" }),
    ).toBeVisible();
  });

  await test.step("Reports: the tabs, the period, the figure, then a card per category", async () => {
    await page.goto("/reports?tab=spending");
    const total = page.getByTestId("spending-total");
    await expect(total).toHaveText(/314[,.]85/);
    expect(await face(total)).toBe("28/600");
    await onFirstScreen(page, total);
    await expect(page.getByTestId("spending-compare")).toBeVisible();
    const tabs = page.getByRole("tablist");
    await expect(tabs.getByRole("tab")).toHaveCount(4);
    expect((await tabs.getByRole("tab").first().boundingBox())!.height).toBe(
      44,
    );
    await expect(page.getByTestId("report-period")).toBeVisible();
    const rows = page.getByTestId("spending-row");
    await expect(rows).toHaveCount(3);
    expect((await rows.first().boundingBox())!.height).toBeGreaterThanOrEqual(
      56,
    );
    // A card spans the screen, edge to edge, the first on the first screen.
    expect((await rows.first().boundingBox())!.width).toBe(390);
    await onFirstScreen(page, rows.first());
    // Spending or income, and the grouping: one button, one sheet.
    await page.getByRole("button", { name: "Spending by category" }).tap();
    await page
      .getByRole("dialog", { name: "Spending or income" })
      .getByRole("group", { name: "Group by" })
      .getByRole("button", { name: "Payee" })
      .tap();
    await expect(page).toHaveURL(/by=payee/);
    await page.getByRole("button", { name: "Spending by payee" }).tap();
    await page
      .getByRole("dialog", { name: "Spending or income" })
      .getByRole("button", { name: "Category" })
      .tap();
    await expect(rows).toHaveCount(3);
    await noSideways(page);
    await rows.filter({ hasText: "Groceries" }).tap();
    await expect(page.getByTestId("spending-drill")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("spending-drill")).toHaveCount(0);
  });

  await test.step("Reports: the span from a sheet, Filters in the slot, Add transaction in the middle", async () => {
    await page.getByRole("button", { name: "Period: Month" }).tap();
    await page
      .getByRole("dialog", { name: "Period" })
      .getByRole("button", { name: "Year", exact: true })
      .tap();
    await expect(page).toHaveURL(/p=year/);
    await expect(page.getByTestId("report-period")).toHaveText(
      String(now.getFullYear()),
    );
    await bar(page).getByRole("button", { name: "Filters" }).tap();
    await expect(page.getByRole("dialog", { name: "Filters" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await bar(page)
      .getByRole("button", { name: /Add transaction/ })
      .tap();
    await expect(
      page.getByRole("dialog", { name: "New transaction" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // Every tab fits the width.
    for (const tab of ["Cash flow", "Balances", "Vehicle"]) {
      await page.getByRole("tab", { name: tab }).tap();
      await expect(page.getByRole("tab", { name: tab })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await page.waitForLoadState("networkidle");
      await noSideways(page);
    }
  });

  await test.step("Vehicles: a card per vehicle with its four figures", async () => {
    await page.goto("/vehicles");
    const card = page.getByTestId(`vehicle-row-${car}`);
    await expect(card).toContainText("Family car");
    await expect(card).toContainText("AB 123 CD");
    for (const label of ["Fuel", "Distance", "Per km", "Consumption"])
      await expect(card).toContainText(label);
    await expect(card).toContainText(/163[,.]80/);
    await expect(card).toContainText(/1[.,]?200 km/);
    await expect(card).toContainText("Last fill");
    await onFirstScreen(page, card);
    await expect(
      page.getByTestId(/^vehicle-row-/).filter({ hasText: "Scooter" }),
    ).toContainText("No fuel payments linked yet");
    await noSideways(page);
    await card.getByRole("button", { name: /^Family car/ }).tap();
    await expect(page.getByRole("dialog")).toContainText("Family car");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await card
      .getByRole("button", { name: "Open the report for Family car" })
      .tap();
    await expect(page).toHaveURL(new RegExp(`/reports\\?tab=vehicle&v=${car}`));
  });

  await test.step("Vehicles: Add vehicle in the middle, Report in the Filters slot", async () => {
    await page.goto("/vehicles");
    await bar(page)
      .getByRole("button", { name: /Add vehicle/ })
      .tap();
    await expect(
      page.getByRole("dialog", { name: "New vehicle" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await bar(page).getByRole("link", { name: "Report" }).tap();
    await expect(page).toHaveURL(/\/reports\?tab=vehicle/);
  });

  // AI insights needs the AI on: pointed nowhere, then put back as it was.
  // No report is written here, so the page says so in one line.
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
          features: { ...before.features, reports: true },
        }),
      });
    },
    { H, before },
  );
  try {
    await test.step("AI insights: Generate now in the middle, Month in the Filters slot", async () => {
      await page.goto("/insights");
      await expect(
        page.getByText("No report yet. Pick a month and generate one."),
      ).toBeVisible();
      await expect(
        bar(page).getByRole("button", { name: /Generate now/ }),
      ).toBeEnabled();
      // The month is the bar's, not the page's.
      await expect(page.locator('main input[aria-label="Month"]')).toHaveCount(
        0,
      );
      await bar(page).getByRole("button", { name: "Month" }).tap();
      const sheet = page.getByRole("dialog", { name: "Month" });
      // The sheet's months, by name: the last whole month is the one shown.
      const monthAgo = (k: number) =>
        new Intl.DateTimeFormat("en", {
          month: "long",
          year: "numeric",
          timeZone: "UTC",
        }).format(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - k, 1));
      const month = (k: number) =>
        page
          .getByRole("dialog", { name: "Month" })
          .getByRole("button", { name: monthAgo(k), exact: true });
      await expect(month(1)).toHaveAttribute("aria-pressed", "true");
      await month(2).tap();
      await expect(sheet).toHaveCount(0);
      await bar(page).getByRole("button", { name: "Month" }).tap();
      await expect(month(2)).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("Escape");
      await noSideways(page);
      await bar(page).getByRole("button", { name: "More" }).tap();
      await expect(
        page
          .getByRole("dialog", { name: "More" })
          .getByRole("link", { name: "Open Settings › AI" }),
      ).toHaveAttribute("href", "/settings/ai");
      await page.keyboard.press("Escape");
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

  await test.step("the desktop keeps its own pages", async () => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/budget");
    await expect(page.getByTestId("budget-table")).toContainText("Planned");
    await page.goto("/goals");
    await expect(page.getByTestId("goals-saved")).toBeVisible();
    await expect(page.getByTestId("goals-left")).toHaveCount(0);
    await page.goto("/vehicles");
    await expect(page.getByTestId("vehicles-table")).toContainText("Last fill");
  });
});
