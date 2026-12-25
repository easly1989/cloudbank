import { expect, test, type Page } from "@playwright/test";

import { small } from "../phoneTargets";

// The public demo build (#420): its front door, what it tells the reader, and
// what it leaves out. Runs only against a demo image (npm run test:demo).

async function startDemo(page: Page) {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(
    page.getByRole("heading", { name: "Try CloudBank" }),
  ).toBeVisible();
  // One button, no form: nothing to sign up for.
  await expect(page.getByLabel("Username")).toHaveCount(0);
  await page.getByRole("button", { name: "Start the demo" }).click();
  await expect(page.locator("[data-demo-banner]")).toBeVisible();
}

test("one button makes an account, and the demo says what it is", async ({
  page,
}) => {
  await startDemo(page);
  await expect(
    page.getByText("Everything you see or change is thrown away"),
  ).toHaveCount(0);

  // One line saying what the data is; the notice opens only from it (#821).
  const band = page.locator("[data-demo-banner]");
  await expect(band).toContainText("Made-up data.");
  const notice = page.getByRole("dialog", { name: "About this demo" });
  await expect(notice).toHaveCount(0);
  await band.getByRole("button", { name: "What's different here?" }).click();
  await expect(notice).toContainText("An update can come at any time of day.");
  await expect(notice).toContainText("The bank connection is a pretend bank.");
  await notice.getByRole("button", { name: "Got it" }).click();
  await expect(notice).toBeHidden();

  // On a phone the band stays one line, its link an icon with the same name.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    band.getByRole("button", { name: "What's different here?" }),
  ).toBeVisible();
  expect((await band.boundingBox())!.height).toBeLessThan(50);
  await page.setViewportSize({ width: 1280, height: 800 });

  // A year of made-up money is there to look at.
  await page.goto("/transactions");
  await expect(page.getByText("Weekly shop").nth(2)).toBeVisible();
});

test("what the demo switched off is not offered", async ({ page }) => {
  await startDemo(page);

  await page.goto("/settings/account");
  const rail = page.getByRole("navigation", { name: "Settings" });
  await expect(rail.getByRole("link", { name: "Account" })).toBeVisible();
  for (const gone of ["Administration", "AI"]) {
    await expect(
      rail.getByRole("link", { name: gone, exact: true }),
    ).toHaveCount(0);
  }
  await expect(rail.getByRole("link", { name: "Connections" })).toBeVisible();
  // Signing in is the demo's own: no password, two-factor or tokens (#800).
  await expect(page.getByText("Two-factor authentication")).toHaveCount(0);
  await page.goto("/settings/connections");
  await expect(page.getByRole("link", { name: /^Bank mails/ })).toHaveCount(0);

  await page.goto("/settings/wallet/backup");
  await expect(
    page.getByRole("button", { name: "Download backup" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Restore", exact: true }),
  ).toHaveCount(0);

  for (const path of [
    "/api/v1/auth/tokens",
    "/api/v1/auth/phones",
    "/api/v1/admin/users",
  ]) {
    expect((await page.request.get(path)).status()).toBe(404);
  }
});

test("the pretend bank syncs", async ({ page }) => {
  await startDemo(page);

  await page.goto("/settings/connections/bank-sync");
  await expect(page.getByText("Pretend bank").first()).toBeVisible();
  await expect(page.getByText("SimpleFIN")).toHaveCount(0);
  await page.getByRole("button", { name: "Sync now" }).first().click();
  await expect(page.getByText(/^Imported [1-9]\d*, reconciled/)).toBeVisible();
});

// Bank sync on a phone (#926): the middle button connects one pretend bank a
// press, and the connected bank's controls (its days, Sync now, the bin) are
// pressed with a finger.
test.describe("on a phone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test("Connect a bank connects one bank, and every target is 44px", async ({
    page,
  }) => {
    await startDemo(page);
    await page.goto("/settings/connections/bank-sync");
    const banks = page.getByRole("button", { name: "Sync now" });
    await expect(banks.first()).toBeVisible();
    const before = await banks.count();
    await page
      .getByRole("navigation", { name: "Page actions" })
      .getByRole("button", { name: "Connect a bank" })
      .tap();
    await expect(banks).toHaveCount(before + 1);
    await page.waitForLoadState("networkidle");
    await expect(banks).toHaveCount(before + 1);
    expect(await small(page)).toEqual([]);

    // From Connections, its own Connect a bank lands here and connects once.
    await page.goto("/settings/connections");
    await page
      .getByRole("navigation", { name: "Page actions" })
      .getByRole("button", { name: "Connect a bank" })
      .tap();
    await expect(page).toHaveURL(/\/settings\/connections\/bank-sync$/);
    await expect(banks).toHaveCount(before + 2);
    await page.waitForLoadState("networkidle");
    await expect(banks).toHaveCount(before + 2);
  });
});

// The demo has no AI: no page asks for its settings, which answer 404 there,
// and none asks again a second later (#837).
test("no page asks for the AI settings", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/v1/ai/settings")
      asked.push(r.url());
  });
  await startDemo(page);
  for (const path of ["/", "/transactions", "/payees", "/review", "/reports"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
  }
  // Insights, reached by its address, says the AI is off instead of waiting
  // for settings it never asks for.
  await page.goto("/insights");
  await expect(page.getByText("The AI does not write reports")).toBeVisible();
  // A retry would come a second after a failed request.
  await page.waitForTimeout(1500);
  expect(asked).toEqual([]);
});
