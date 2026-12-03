import { expect, test, type Page } from "@playwright/test";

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
}

// The tours would offer themselves on every page; these tests are not about them.
async function noTourOffers(page: Page) {
  const res = await page.request.get("/api/v1/auth/me");
  const me = await res.json();
  await page.request.patch("/api/v1/auth/me", {
    headers: { "X-Requested-With": "XMLHttpRequest" },
    data: { preferences: { ...me.preferences, tourOffers: false } },
  });
}

test("one button makes an account, and the demo says what it is", async ({
  page,
}) => {
  await startDemo(page);

  const notice = page.getByRole("dialog", {
    name: "Welcome to the CloudBank demo",
  });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("An update can come at any time of day.");
  await expect(notice).toContainText("The bank connection is a pretend bank.");
  await notice.getByRole("button", { name: "Got it" }).click();
  await expect(notice).toBeHidden();

  const band = page.locator("[data-demo-banner]");
  await expect(band).toContainText("whenever the demo is updated");
  await band.getByRole("button", { name: "What's different here?" }).click();
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Got it" }).click();

  // Read once, the notice does not come back by itself.
  await noTourOffers(page);
  await page.reload();
  await expect(band).toBeVisible();
  await expect(notice).toHaveCount(0);

  // A year of made-up money is there to look at.
  await page.goto("/transactions");
  await expect(page.getByText("Weekly shop").nth(2)).toBeVisible();
});

test("what the demo switched off is not offered", async ({ page }) => {
  await startDemo(page);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Got it" })
    .click();
  await noTourOffers(page);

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

  for (const path of ["/api/v1/auth/tokens", "/api/v1/admin/users"]) {
    expect((await page.request.get(path)).status()).toBe(404);
  }
});

test("the pretend bank syncs", async ({ page }) => {
  await startDemo(page);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Got it" })
    .click();
  await noTourOffers(page);

  await page.goto("/settings/connections/bank-sync");
  await expect(page.getByText("Pretend bank").first()).toBeVisible();
  await expect(page.getByText("SimpleFIN")).toHaveCount(0);
  await page.getByRole("button", { name: "Sync now" }).first().click();
  await expect(page.getByText(/^Imported [1-9]\d*, reconciled/)).toBeVisible();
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
  await page
    .getByRole("dialog", { name: "Welcome to the CloudBank demo" })
    .getByRole("button", { name: "Got it" })
    .click();
  await noTourOffers(page);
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
