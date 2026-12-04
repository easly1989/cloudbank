import { expect, test } from "@playwright/test";

// The menu in three groups (#812, B2 and G2 of the #810 mockup): Money with the
// overview first and Review between Transactions and Schedules, Planning, and
// Data, closed, saying how many pages it holds. With Data open the whole menu
// fits a 900px window. Named "zrl-" so it runs after the main journey, whose
// admin it reuses; it signs in by itself when run alone.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

test.use({ viewport: { width: 1440, height: 900 } });

test("the menu is Money, Planning and Data, with Review and its count", async ({
  page,
}) => {
  await page.goto("/");
  const walletId = await page.evaluate(async (H) => {
    const needsSetup = (await (await fetch("/api/v1/setup/status")).json())
      .needsSetup as boolean;
    await fetch(needsSetup ? "/api/v1/setup" : "/api/v1/auth/login", {
      method: "POST",
      headers: H,
      body: JSON.stringify(
        needsSetup
          ? { username: "admin", email: "a@b.com", password: "supersecret1" }
          : { username: "admin", password: "supersecret1" },
      ),
    });
    const me = await (await fetch("/api/v1/auth/me")).json();
    const { navLayout: _old, ...rest } = me.preferences ?? {};
    await fetch("/api/v1/auth/me", {
      method: "PATCH",
      headers: H,
      body: JSON.stringify({
        preferences: { ...rest, tutorialSeen: true, tourOffers: false },
      }),
    });
    let wallets = await (await fetch("/api/v1/wallets")).json();
    if (!Array.isArray(wallets) || wallets.length === 0) {
      await fetch("/api/v1/wallets", {
        method: "POST",
        headers: H,
        body: JSON.stringify({ title: "Menu", baseCurrency: "EUR" }),
      });
      wallets = await (await fetch("/api/v1/wallets")).json();
    }
    return wallets[0].id as number;
  }, H);
  await page.evaluate(() => localStorage.removeItem("cb.nav.collapsedGroups"));
  await page.evaluate(
    (id) => localStorage.setItem("cb.currentWalletId", String(id)),
    walletId,
  );
  await page.reload();
  await page.waitForLoadState("networkidle");
  const nav = page.locator("nav").first();

  // The groups, in order, and Money's pages.
  const heads = nav.locator(".cb-nav-group-toggle");
  await expect(heads).toHaveCount(3);
  await expect(heads.nth(0)).toHaveText(/^Money/);
  await expect(heads.nth(1)).toHaveText(/^Planning/);
  await expect(heads.nth(2)).toHaveText(/^Data/);
  const money = heads.nth(0).locator("xpath=..").getByRole("link");
  await expect(money.nth(0)).toHaveText("Dashboard");
  await expect(money.nth(1)).toHaveText("Accounts");
  await expect(money.nth(2)).toHaveText("Transactions");
  await expect(money.nth(3)).toHaveText(/^Review/);
  await expect(money.nth(4)).toHaveText("Schedules");

  // Review counts what waits for it, as the overview does.
  const counts = await page.evaluate(
    async (id) =>
      (await fetch(`/api/v1/wallets/${id}/transactions/review/counts`)).json(),
    walletId,
  );
  const waiting = counts.needsCategory + counts.duplicates;
  const review = nav.getByRole("link", {
    name: waiting > 0 ? `Review, ${waiting} waiting` : "Review",
  });
  await expect(review).toBeVisible();
  await expect(review.locator(".cb-nav-count")).toHaveCount(
    waiting > 0 ? 1 : 0,
  );

  // Data starts closed and says how many pages it holds; open, they show.
  await expect(heads.nth(2)).toHaveAttribute("aria-expanded", "false");
  await expect(heads.nth(2)).toContainText("6");
  await heads.nth(2).click();
  await expect(nav.getByRole("link", { name: "Categories" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Currencies" })).toBeVisible();

  // With Data open the menu fits 900px: its list does not scroll.
  await expect(nav.getByRole("link", { name: "Currencies" })).toBeInViewport();
  const scrolls = await page.evaluate(async () => {
    await new Promise((r) =>
      requestAnimationFrame(() => requestAnimationFrame(r)),
    );
    const v = document.querySelector(
      ".cb-sidebar .mantine-ScrollArea-viewport",
    );
    return v ? v.scrollHeight - v.clientHeight : -1;
  });
  expect(scrolls).toBeLessThanOrEqual(0);

  // Review is a page of the menu.
  await review.click();
  await expect(page).toHaveURL(/\/review$/);

  // Leave Data closed for the specs after this one.
  await page.evaluate(() => localStorage.removeItem("cb.nav.collapsedGroups"));
});
