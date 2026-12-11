import { expect, test } from "@playwright/test";

// Filters on a phone (#502): the register's toolbar keeps one line and only
// the count, the panel rises over the ledger with the chips at its head, and
// a ledger emptied by its filters says so rather than calling the account
// empty. Named "zv-" so it runs after the main journey, whose admin it reuses.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});

test("a phone shows the filters' count, and their chips in the panel", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const accountId = await page.evaluate(async (H) => {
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
    await fetch("/api/v1/auth/me", {
      method: "PATCH",
      headers: H,
      body: JSON.stringify({
        preferences: { tutorialSeen: true, tourOffers: false },
      }),
    });
    let wallets = await (await fetch("/api/v1/wallets")).json();
    if (!Array.isArray(wallets) || wallets.length === 0) {
      await fetch("/api/v1/wallets", {
        method: "POST",
        headers: H,
        body: JSON.stringify({ title: "Filters", baseCurrency: "EUR" }),
      });
      wallets = await (await fetch("/api/v1/wallets")).json();
    }
    const w = wallets[0].id;
    const acc = await (
      await fetch(`/api/v1/wallets/${w}/accounts`, {
        method: "POST",
        headers: H,
        body: JSON.stringify({
          name: `Phone filters ${Date.now()}`,
          type: "bank",
        }),
      })
    ).json();
    await fetch(`/api/v1/wallets/${w}/transactions`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({
        accountId: acc.id,
        date: "2026-01-15",
        amount: -1250,
        memo: "Coffee",
      }),
    });
    return acc.id as number;
  }, H);

  // Three filters on, one of which hides the only row.
  await page.goto(`/transactions?account=${accountId}&xf=none&hf=1&amin=-100`);
  const bar = page.getByRole("navigation", { name: "Page actions" });
  const filters = bar.getByRole("button", { name: "Filters, 3" });
  const chips = page.getByTestId("filter-chips");

  await test.step("the bar keeps the count, the chips sit under the balances", async () => {
    await expect(filters).toBeVisible();
    await expect(chips).toContainText("No transfers");
    // A phone has no toolbar (#921): search and filters are the bar's.
    await expect(page.locator('[data-tour="register-toolbar"]')).toHaveCount(1);
    await expect(page.locator(".cb-register-toolbar")).toHaveCount(0);
  });

  await test.step("an emptied ledger says the filters did it", async () => {
    await expect(
      page.getByText("No transaction matches the filters."),
    ).toBeVisible();
  });

  await test.step("a chip removes its filter; the sheet shows the count", async () => {
    await chips
      .getByRole("button", { name: "Remove the Minimum amount filter" })
      .click();
    await expect(bar.getByRole("button", { name: "Filters, 2" })).toBeVisible();
    await bar.getByRole("button", { name: "Filters, 2" }).click();
    const sheet = page.getByRole("dialog", { name: "Filters" });
    await expect(sheet).toBeVisible();
    // It stops at the bar, which stays in view with Filters marked.
    const box = (await sheet.boundingBox())!;
    const barBox = (await bar.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(barBox.y + 1);
    await expect(
      bar.getByRole("button", { name: "Filters, 2" }),
    ).toHaveAttribute("aria-expanded", "true");
    await sheet.getByRole("button", { name: "Show 1 transaction" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByText("Coffee")).toBeVisible();
  });
});
