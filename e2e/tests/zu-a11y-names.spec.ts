import { expect, test, type Page } from "@playwright/test";

// What a screen reader hears (#820): a row's buttons say which transaction
// they act on, the sort buttons are named by their column, a goal's bar says
// the money rather than a bare percentage, and the wallet card is named by
// what it shows.
//
// Named "zu-" so it runs after the main journey, whose admin it reuses; it also
// sets itself up when run alone.

async function ready(page: Page): Promise<number> {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  return page.evaluate(async () => {
    const h = {
      "Content-Type": "application/json",
      "X-Requested-With": "XMLHttpRequest",
    };
    const post = async (url: string, body: unknown) =>
      (
        await fetch(url, {
          method: "POST",
          credentials: "same-origin",
          headers: h,
          body: JSON.stringify(body),
        })
      ).json();
    const needsSetup = (await (await fetch("/api/v1/setup/status")).json())
      .needsSetup as boolean;
    await post(
      needsSetup ? "/api/v1/setup" : "/api/v1/auth/login",
      needsSetup
        ? { username: "admin", email: "a@b.com", password: "supersecret1" }
        : { username: "admin", password: "supersecret1" },
    );
    await fetch("/api/v1/auth/me", {
      method: "PATCH",
      credentials: "same-origin",
      headers: h,
      body: JSON.stringify({
        preferences: { tutorialSeen: true, tourOffers: false },
      }),
    });
    let wallets = await (
      await fetch("/api/v1/wallets", { credentials: "same-origin" })
    ).json();
    if (!Array.isArray(wallets) || wallets.length === 0) {
      await post("/api/v1/wallets", { title: "Names", baseCurrency: "EUR" });
      wallets = await (
        await fetch("/api/v1/wallets", { credentials: "same-origin" })
      ).json();
    }
    const base = `/api/v1/wallets/${wallets[0].id}`;
    const acc = await post(`${base}/accounts`, {
      name: "Names probe",
      type: "bank",
    });
    const payee = await post(`${base}/payees`, { name: "Names probe shop" });
    await post(`${base}/transactions`, {
      accountId: acc.id,
      date: "2026-03-01",
      amount: -1234,
      payeeId: payee.id,
    });
    await post(`${base}/goals`, {
      name: "Names probe goal",
      targetAmount: 180000,
    });
    return acc.id as number;
  });
}

test("controls are named for what they act on", async ({ page }) => {
  test.setTimeout(120_000);
  const accountId = await ready(page);

  await test.step("a row's buttons name their transaction", async () => {
    await page.goto(`/transactions?account=${accountId}`);
    const row = page.locator("[data-row-id]", { hasText: "Names probe shop" });
    await expect(
      row.getByRole("button", {
        name: /^Edit Names probe shop, .+, -12[.,]34/,
      }),
    ).toBeVisible();
    await expect(
      row.getByRole("button", { name: /^Delete Names probe shop, / }),
    ).toBeVisible();
    await expect(
      row.getByRole("checkbox", { name: /^Select Names probe shop, / }),
    ).toBeAttached();
  });

  await test.step("a sort button is named by its column", async () => {
    const amount = page.getByRole("button", { name: "Amount", exact: true });
    await expect(amount).toHaveAccessibleDescription("Sort by this column");
    // A figure's heading sits at the right of its column, over the figures.
    const head = await amount.boundingBox();
    const text = await amount.getByText("Amount").boundingBox();
    expect(head && text).toBeTruthy();
    expect(head!.x + head!.width - (text!.x + text!.width)).toBeLessThan(20);
  });

  await test.step("the wallet card is named by what it shows", async () => {
    await expect(
      page.getByRole("button", { name: /^Wallet\b/ }),
    ).toHaveAccessibleDescription("Switch wallet");
  });

  await test.step("a goal's bar says the money", async () => {
    await page.goto("/goals");
    await expect(
      page.getByRole("progressbar", { name: "Names probe goal" }).first(),
    ).toHaveAttribute("aria-valuetext", /0[.,]00.* of .*1[.,]?800[.,]00/);
  });
});
