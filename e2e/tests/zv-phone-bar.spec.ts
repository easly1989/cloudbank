import { type Page, expect, test } from "@playwright/test";

// The phone's bottom bar (#825): under 768px every page has Menu, Search, the
// page's main action, the Filters slot and More at the bottom; the desktop has
// none of it. Named "zv-" so it runs after the main journey, whose admin it
// reuses.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});

/** Signs in and makes sure the wallet has an account; returns its id. */
async function ready(page: Page): Promise<number> {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  return page.evaluate(async (H) => {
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
        body: JSON.stringify({ title: "Phone bar", baseCurrency: "EUR" }),
      });
      wallets = await (await fetch("/api/v1/wallets")).json();
    }
    const w = wallets[0].id;
    const acc = await (
      await fetch(`/api/v1/wallets/${w}/accounts`, {
        method: "POST",
        headers: H,
        body: JSON.stringify({ name: `Phone bar ${Date.now()}`, type: "bank" }),
      })
    ).json();
    return acc.id as number;
  }, H);
}

test("Menu, More and + work from the bottom bar on two pages", async ({
  page,
}) => {
  const accountId = await ready(page);
  const bar = page.getByRole("navigation", { name: "Page actions" });

  await test.step("the register: its actions in More, Add transaction in the middle", async () => {
    await page.goto(`/transactions?account=${accountId}`);
    await expect(bar).toBeVisible();

    await bar.getByRole("button", { name: "Menu" }).click();
    const menu = page.getByRole("dialog", { name: "Menu" });
    await expect(
      menu.getByRole("link", { name: "Accounts", exact: true }),
    ).toBeVisible();
    await expect(bar.getByRole("button", { name: "Menu" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    // The open slot closes its sheet.
    await bar.getByRole("button", { name: "Menu" }).click();
    await expect(menu).toBeHidden();

    await bar.getByRole("button", { name: "More actions" }).click();
    const more = page.getByRole("dialog", { name: "More" });
    for (const name of [
      "Import",
      "Reconcile",
      "Transfer",
      "Hide amounts",
      "Tour of this page",
    ])
      await expect(
        more.getByRole(name === "Import" ? "link" : "button", { name }),
      ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(more).toBeHidden();

    await bar.getByRole("button", { name: "Add transaction" }).click();
    await expect(page.locator(".txnFormContent").first()).toBeVisible();
    await page.keyboard.press("Escape");
  });

  await test.step("Accounts: the menu leads there, + adds an account", async () => {
    await bar.getByRole("button", { name: "Menu" }).click();
    await page
      .getByRole("dialog", { name: "Menu" })
      .getByRole("link", { name: "Accounts", exact: true })
      .click();
    await expect(page).toHaveURL(/\/accounts$/);
    await expect(page.getByRole("dialog", { name: "Menu" })).toBeHidden();

    await bar.getByRole("button", { name: "More actions" }).click();
    const more = page.getByRole("dialog", { name: "More" });
    await expect(
      more.getByRole("button", { name: "Hide amounts" }),
    ).toBeVisible();
    await expect(
      more.getByRole("button", { name: "Tour of this page" }),
    ).toBeVisible();
    await more.getByRole("button", { name: "Hide amounts" }).click();
    await expect(page.locator("html")).toHaveClass(/cb-private/);
    await bar.getByRole("button", { name: "More actions" }).click();
    await more.getByRole("button", { name: "Show amounts" }).click();
    await expect(page.locator("html")).not.toHaveClass(/cb-private/);

    await bar.getByRole("button", { name: "Add account" }).click();
    await expect(
      page.getByRole("dialog", { name: "New account" }),
    ).toBeVisible();
  });

  await test.step("a desktop has no bottom bar", async () => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/accounts");
    await expect(
      page.getByRole("heading", { name: "Accounts", level: 1 }),
    ).toBeVisible();
    await expect(page.locator("[data-phone-bar]")).toHaveCount(0);
  });
});
