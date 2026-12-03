import { expect, test, type Page } from "@playwright/test";

// The register's hover tip (#878): the text a cell cuts off, the whole row, or
// nothing, as Settings › Personalization › Register says. On a wallet of its
// own; it signs in as the main journey's admin, or sets it up when run alone.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

const LONG =
  "Weekly shop, detergent and a birthday present for Giulia, split with Marco who still owes 23.40 for his half of the cake and the candles";

test.use({ viewport: { width: 1440, height: 900 } });

async function openRegister(page: Page, tip: "none" | "text" | "row") {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const ids = await page.evaluate(
    async ({ h, tip, memo }) => {
      const call = async (method: string, url: string, body?: unknown) => {
        const r = await fetch(url, {
          method,
          headers: h,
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
          registerTip: tip,
          registerTipDelay: 250,
          registerTipKeys: true,
        },
      });
      const w = await call("POST", "/api/v1/wallets", {
        title: `Tips ${Date.now()}`,
        baseCurrency: "EUR",
      });
      const base = `/api/v1/wallets/${w.id}`;
      const acc = await call("POST", `${base}/accounts`, {
        name: "Checking",
        type: "bank",
        initialBalance: 100000,
      });
      const payee = await call("POST", `${base}/payees`, {
        name: "Corner Grocery",
      });
      const today = new Date().toISOString().slice(0, 10);
      await call("POST", `${base}/transactions`, {
        accountId: acc.id,
        date: today,
        amount: -8735,
        payeeId: payee.id,
        memo,
        paymentMode: 1,
        info: "REF-4421",
        tags: ["family"],
      });
      await call("POST", `${base}/transactions`, {
        accountId: acc.id,
        date: today,
        amount: -250,
        memo: "Bread",
      });
      return { wallet: w.id as number, account: acc.id as number };
    },
    { h: H, tip, memo: LONG },
  );
  await page.evaluate((id) => {
    localStorage.setItem("cb.currentWalletId", String(id));
  }, ids.wallet);
  await page.goto(`/transactions?account=${ids.account}`);
  await expect(page.getByText("Bread").first()).toBeVisible();
}

const tooltip = (page: Page) => page.getByRole("tooltip");

test("the full text of a cut memo shows on hover, and only for a cut one", async ({
  page,
}) => {
  await openRegister(page, "text");

  await test.step("a cut memo shows whole, with its column's name", async () => {
    await page.getByText(LONG).first().hover();
    await expect(tooltip(page)).toBeVisible();
    await expect(tooltip(page)).toContainText("Memo");
    await expect(tooltip(page)).toContainText("the cake and the candles");
    // Under the row it explains, which it does not cover (#880).
    const row = page.locator("[data-row-id]", { hasText: "Corner Grocery" });
    const rowBox = (await row.boundingBox())!;
    expect((await tooltip(page).boundingBox())!.y).toBeGreaterThanOrEqual(
      rowBox.y + rowBox.height,
    );
    // And it stays while the pointer does: a render under a still pointer
    // once restarted the wait for ever.
    await page.waitForTimeout(800);
    await expect(tooltip(page)).toBeVisible();
  });

  await test.step("a memo read whole shows nothing", async () => {
    await page.getByText("Bread").first().hover();
    await page.waitForTimeout(600);
    await expect(tooltip(page)).toHaveCount(0);
  });

  await test.step("the keyboard cursor brings it too, Escape takes it away", async () => {
    await page.mouse.move(5, 5);
    await page.getByRole("region", { name: "Account ledger" }).focus();
    // Both rows are today's, in an order this test does not fix: the cursor
    // goes down until it reaches the cut memo.
    for (let i = 0; i < 2 && (await tooltip(page).count()) === 0; i++) {
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(500);
    }
    await expect(tooltip(page)).toContainText("the cake and the candles");
    await page.keyboard.press("Escape");
    await expect(tooltip(page)).toHaveCount(0);
  });
});

test("the row card shows the whole transaction", async ({ page }) => {
  await openRegister(page, "row");
  await page.getByText("Corner Grocery").first().hover();
  const card = tooltip(page);
  await expect(card).toBeVisible();
  await expect(card).toContainText("Corner Grocery");
  await expect(card).toContainText("the cake and the candles");
  await expect(card).toContainText("Credit card");
  await expect(card).toContainText("family");
  await expect(card).toContainText("REF-4421");
  // No status line for a transaction with none (#880).
  await expect(card).not.toContainText("Status");
  // Inside the window.
  const box = (await card.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1440);
  expect(box.y + box.height).toBeLessThanOrEqual(900);
});

test("Settings turns it off", async ({ page }) => {
  await openRegister(page, "text");
  const register = page.url();
  await page.goto("/settings/personalization");
  await page
    .getByRole("combobox", { name: "Hover tips in the register" })
    .click();
  const saved = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/v1/auth/me") && r.request().method() === "PATCH",
  );
  await page.getByRole("option", { name: "None" }).click();
  expect((await saved).ok()).toBe(true);
  await page.goto(register);
  await page.getByText(LONG).first().hover();
  await page.waitForTimeout(600);
  await expect(tooltip(page)).toHaveCount(0);
});
