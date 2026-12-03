import { expect, test } from "@playwright/test";

// Back after a change comes back with the change (#882). The browser answers a
// Back navigation's requests from its cache, and the API's answers used to be
// kept there: the register came back with the date format from before. On a
// wallet of its own; it signs in as the main journey's admin, or sets it up.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

test.use({ viewport: { width: 1440, height: 900 } });

// The admin is shared with the specs that follow: their dates go back to ISO.
test.afterEach(async ({ page }) => {
  await page.evaluate(async (h) => {
    const me = await (await fetch("/api/v1/auth/me", { headers: h })).json();
    await fetch("/api/v1/auth/me", {
      method: "PATCH",
      headers: h,
      body: JSON.stringify({
        preferences: { ...me.preferences, dateFormat: "iso" },
      }),
    });
  }, H);
});

test("a setting changed in Settings holds after going Back", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const ids = await page.evaluate(async (h) => {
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
        dateFormat: "iso",
      },
    });
    const w = await call("POST", "/api/v1/wallets", {
      title: `Back ${Date.now()}`,
      baseCurrency: "EUR",
    });
    const base = `/api/v1/wallets/${w.id}`;
    const acc = await call("POST", `${base}/accounts`, {
      name: "Checking",
      type: "bank",
      initialBalance: 100000,
    });
    await call("POST", `${base}/transactions`, {
      accountId: acc.id,
      date: "2026-01-31",
      amount: -1250,
      memo: "Coffee beans",
    });
    return { wallet: w.id as number, account: acc.id as number };
  }, H);
  await page.evaluate((id) => {
    localStorage.setItem("cb.currentWalletId", String(id));
  }, ids.wallet);

  await page.goto(`/transactions?account=${ids.account}`);
  await expect(page.getByText("2026-01-31").first()).toBeVisible();

  await page.goto("/settings/account");
  await page.getByRole("combobox", { name: "Date format" }).click();
  const saved = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/v1/auth/me") && r.request().method() === "PATCH",
  );
  await page.getByRole("option", { name: "31/01/2026" }).click();
  expect((await saved).ok()).toBe(true);

  await page.goBack();
  await expect(page.getByText("31/01/2026").first()).toBeVisible();
  await expect(page.getByText("2026-01-31")).toHaveCount(0);
});
