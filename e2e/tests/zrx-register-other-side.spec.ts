import { expect, test } from "@playwright/test";

// A transfer row's menu goes to its entry in the other account, which is
// scrolled to even when it is far down, and the browser's Back returns.
//
// Named "zr-" so it runs after the main journey, whose admin it reuses; it also
// sets itself up when run alone.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

test("a transfer leads to its other side, and Back returns", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const ids = await page.evaluate(
    async ({ h }) => {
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
        },
      });
      const w = await call("POST", "/api/v1/wallets", {
        title: `Other side ${Date.now()}`,
        baseCurrency: "EUR",
      });
      const base = `/api/v1/wallets/${w.id}`;
      const checking = await call("POST", `${base}/accounts`, {
        name: "Checking",
        type: "checking",
      });
      const savings = await call("POST", `${base}/accounts`, {
        name: "Savings",
        type: "savings",
      });
      await call("POST", `${base}/transfers`, {
        fromAccountId: checking.id,
        toAccountId: savings.id,
        date: "2025-01-15",
        fromAmount: 10000,
        memo: "Monthly saving",
        status: 0,
      });
      // Enough newer rows that the entry is on a page not read at first.
      for (let i = 0; i < 260; i++)
        await call("POST", `${base}/transactions`, {
          accountId: savings.id,
          date: `2025-${String(2 + (i % 10)).padStart(2, "0")}-10`,
          amount: 100 + i,
          paymentMode: 0,
          status: 0,
          info: "",
          memo: `Filler ${i}`,
          tags: [],
        });
      return { wallet: w.id as number, account: checking.id as number };
    },
    { h: H },
  );
  await page.evaluate(
    (id) => localStorage.setItem("cb.currentWalletId", String(id)),
    ids.wallet,
  );

  for (const phone of [false, true]) {
    await page.setViewportSize(
      phone ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    );
    await page.goto(`/transactions?account=${ids.account}&xf=only`);
    const row = page.getByText("Monthly saving").first();
    const title = page.locator('[data-tour="register-account"]');
    const go = async () => {
      await row.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Go to other side" }).click();
    };

    await go();
    await expect(title).toContainText("Savings");
    await expect(row).toBeInViewport();
    await expect(page).not.toHaveURL(/xf=/);

    await page.goBack();
    await expect(title).toContainText("Checking");
    await expect(row).toBeInViewport();
    await expect(page).toHaveURL(/xf=only/);

    // Back by the title, then again: it still scrolls to the entry.
    await go();
    await expect(row).toBeInViewport();
    await title.click();
    await page.getByRole("menuitem", { name: "Checking" }).click();
    await expect(title).toContainText("Checking");
    await go();
    await expect(title).toContainText("Savings");
    await expect(row).toBeInViewport();
    await go();
    await expect(title).toContainText("Checking");

    // With a search on, Back returns to a row far down the rows it finds. The
    // letter is in every memo.
    await go();
    await expect(title).toContainText("Savings");
    const there = new URL(page.url()).searchParams;
    await page.goto(
      `/transactions?account=${there.get("account")}&txn=${there.get("txn")}&q=l`,
    );
    await expect(row).toBeInViewport();
    await go();
    await expect(title).toContainText("Checking");
    // Longer than a search waits for the typing to stop.
    await page.waitForTimeout(500);
    await page.goBack();
    await expect(title).toContainText("Savings");
    await page.waitForTimeout(1000);
    await expect(row).toBeInViewport();
    await expect(page).toHaveURL(/q=l/);

    // Not while reconciling: it would drop the ticks.
    await page.goto(`/transactions?account=${ids.account}&reconcile=1`);
    await row.click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Edit" })).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: "Go to other side" }),
    ).toHaveCount(0);
  }
});
