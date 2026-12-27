import { expect, test, type Page } from "@playwright/test";

// The register's account menu fits the window and scrolls, and leaves closed
// accounts out until they are asked for.
//
// Named "zr-" so it runs after the main journey, whose admin it reuses; it also
// sets itself up when run alone.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

/** A wallet of its own with 30 open accounts and one closed. */
async function openRegister(page: Page) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const walletId = await page.evaluate(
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
        title: `Account menu ${Date.now()}`,
        baseCurrency: "EUR",
      });
      const add = (name: string, closed = false) =>
        call("POST", `/api/v1/wallets/${w.id}/accounts`, {
          name,
          type: "checking",
          closed,
        });
      for (let i = 1; i <= 30; i++)
        await add(`Account ${String(i).padStart(2, "0")}`);
      await add("Old account", true);
      return w.id as number;
    },
    { h: H },
  );
  await page.evaluate(
    (id) => localStorage.setItem("cb.currentWalletId", String(id)),
    walletId,
  );
  await page.goto("/transactions");
  await page.waitForLoadState("networkidle");
}

const picker = (page: Page) => page.locator('[data-tour="register-account"]');

for (const size of [
  { width: 1280, height: 720 },
  { width: 390, height: 780 },
]) {
  test(`the account menu scrolls inside a ${size.width}px window`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await openRegister(page);
    await picker(page).click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();

    const box = (await menu.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(size.height);

    // The switch is in view before and after scrolling to the last account.
    const toggle = page.getByRole("menuitemcheckbox", {
      name: "Show closed accounts (1)",
    });
    await expect(toggle).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("menuitem", { name: "Old account" })).toHaveCount(0);

    await toggle.click();
    const old = page.getByRole("menuitem", { name: "Old account closed" });
    await expect(old).toHaveCount(1);
    await expect(old).not.toBeInViewport();
    const first = page.getByRole("menuitem", { name: "Account 01" });
    await first.hover();
    await page.mouse.wheel(0, 5000);
    // Not 1: a scrolled row can end on half a pixel.
    await expect(old).toBeInViewport({ ratio: 0.95 });
    await expect(toggle).toBeInViewport({ ratio: 1 });

    await old.click();
    await expect(picker(page)).toContainText("Old account");

    // The choice is still there after a reload.
    await page.reload();
    await picker(page).click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
  });
}

test("typing in the account menu jumps to the closest account", async ({
  page,
}) => {
  await openRegister(page);
  await picker(page).click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  const last = page.getByRole("menuitem", { name: "Account 30" });
  await expect(last).not.toBeInViewport();

  // The n is a letter here, not the page's New transaction shortcut, and the
  // space part of the name, not a click on the row.
  await page.keyboard.press("Shift+A");
  await page.keyboard.type("ccount 30");
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport({ ratio: 0.95 });
  await expect(menu).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.keyboard.press("Enter");
  await expect(picker(page)).toContainText("Account 30");
});
