import { expect, test, type Page } from "@playwright/test";

// The page tours (#421). What this guards:
//
//   - a tour runs only from the page's ?: no page offers its own (#821);
//   - every step of every tour points at something real. A step whose element
//     was renamed away is skipped (or, if the element has no size, centred), and
//     both look fine to anyone watching, so only a test sees them.
//
// Named "zq-" so it runs after the main journey, whose admin it reuses; it also
// sets itself up when run alone.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

async function ready(page: Page): Promise<number> {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  return page.evaluate(
    async ({ H, preferences }) => {
      const needsSetup = (await (await fetch("/api/v1/setup/status")).json())
        .needsSetup as boolean;
      await fetch(needsSetup ? "/api/v1/setup" : "/api/v1/auth/login", {
        method: "POST",
        credentials: "same-origin",
        headers: H,
        body: JSON.stringify(
          needsSetup
            ? { username: "admin", email: "a@b.com", password: "supersecret1" }
            : { username: "admin", password: "supersecret1" },
        ),
      });
      let wallets = await (
        await fetch("/api/v1/wallets", { credentials: "same-origin" })
      ).json();
      if (!Array.isArray(wallets) || wallets.length === 0) {
        await fetch("/api/v1/wallets", {
          method: "POST",
          credentials: "same-origin",
          headers: H,
          body: JSON.stringify({ title: "Tours", baseCurrency: "EUR" }),
        });
        wallets = await (
          await fetch("/api/v1/wallets", { credentials: "same-origin" })
        ).json();
      }
      // The budget's tour points at its figures and its table, which a
      // wallet shows once it has a budget (#568).
      const wbase = `/api/v1/wallets/${wallets[0].id}`;
      const cats = await (
        await fetch(`${wbase}/categories`, { credentials: "same-origin" })
      ).json();
      let cat = cats.find((c: { name: string }) => c.name === "Tour groceries");
      if (!cat)
        cat = await (
          await fetch(`${wbase}/categories`, {
            method: "POST",
            credentials: "same-origin",
            headers: H,
            body: JSON.stringify({ name: "Tour groceries" }),
          })
        ).json();
      await fetch(`${wbase}/budgets/${cat.id}`, {
        method: "PUT",
        credentials: "same-origin",
        headers: H,
        body: JSON.stringify({ mode: "same", same: -10000 }),
      });
      // The goals' tour points at their figures and their table, which a
      // wallet shows once it has a goal (#572).
      const goals = await (
        await fetch(`${wbase}/goals`, { credentials: "same-origin" })
      ).json();
      if (goals.length === 0)
        await fetch(`${wbase}/goals`, {
          method: "POST",
          credentials: "same-origin",
          headers: H,
          body: JSON.stringify({ name: "Tour goal", targetAmount: 10000 }),
        });
      // The vehicles' tour points at their table, which a wallet shows once
      // it has a vehicle (#574).
      const vehicles = await (
        await fetch(`${wbase}/vehicles`, { credentials: "same-origin" })
      ).json();
      if (vehicles.length === 0)
        await fetch(`${wbase}/vehicles`, {
          method: "POST",
          credentials: "same-origin",
          headers: H,
          body: JSON.stringify({ name: "Tour car", plate: "", notes: "" }),
        });
      const base = `/api/v1/wallets/${wallets[0].id}/accounts`;
      const accounts = await (
        await fetch(base, { credentials: "same-origin" })
      ).json();
      const found = accounts.find(
        (a: { name: string }) => a.name === "Tour probe",
      );
      if (found) return found.id as number;
      const acc = await (
        await fetch(base, {
          method: "POST",
          credentials: "same-origin",
          headers: H,
          body: JSON.stringify({ name: "Tour probe", type: "bank" }),
        })
      ).json();
      // The review's tour also points at the rows from bank mails the bank
      // never booked (#660, #677): one read from a mail a week ago.
      await fetch(`${wbase}/import/commit`, {
        method: "POST",
        credentials: "same-origin",
        headers: H,
        body: JSON.stringify({
          accountId: acc.id,
          rows: [
            {
              date: new Date(Date.now() - 7 * 86_400_000)
                .toISOString()
                .slice(0, 10),
              amount: -4200,
              memo: "Tour mail row",
              importRef: "mail:tour-unconfirmed",
            },
          ],
        }),
      });
      // The review's tour points at its two cards, which a wallet with
      // nothing to review replaces with its end (#570): a duplicate pair.
      for (let i = 0; i < 2; i++)
        await fetch(`${wbase}/transactions`, {
          method: "POST",
          credentials: "same-origin",
          headers: H,
          body: JSON.stringify({
            accountId: acc.id,
            date: "2026-09-10",
            amount: -1234,
            memo: "Tour duplicate",
          }),
        });
      return acc.id as number;
    },
    { H },
  );
}

test("no page offers its tour, and the ? plays it", async ({ page }) => {
  test.setTimeout(60_000);
  await ready(page);
  const card = page.locator("[data-tour-step]");

  await page.goto("/budget");
  await expect(page.getByTestId("budget-table")).toBeVisible();
  // Longer than a page used to settle before its tour was offered.
  await page.waitForTimeout(2000);
  await expect(card).toHaveCount(0);
  await expect(page.locator("[data-tour-offer]")).toHaveCount(0);

  await page.getByRole("button", { name: "Tour of this page" }).click();
  await expect(card).toContainText("The answer first");
  await card.getByRole("button", { name: "Next" }).click();
  await expect(card).toContainText("A month or a year");
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
});

test("every step of every tour points at something on its page", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const accountId = await ready(page);
  // The schedules tour points at the calendar and at what needs the reader,
  // which a wallet shows once it has a schedule (#546); the list pages' tours
  // at their search, which shows once the list has a row (#821).
  await page.evaluate(
    async ({ H, accountId }) => {
      const wallets = await (
        await fetch("/api/v1/wallets", { credentials: "same-origin" })
      ).json();
      const base = `/api/v1/wallets/${wallets[0].id}`;
      const tags = await (
        await fetch(`${base}/tags/manage`, { credentials: "same-origin" })
      ).json();
      if (tags.length === 0)
        await fetch(`${base}/tags`, {
          method: "POST",
          credentials: "same-origin",
          headers: H,
          body: JSON.stringify({ name: "tour" }),
        });
      const rules = await (
        await fetch(`${base}/assignments`, { credentials: "same-origin" })
      ).json();
      if (rules.length === 0)
        await fetch(`${base}/assignments`, {
          method: "POST",
          credentials: "same-origin",
          headers: H,
          body: JSON.stringify({
            matchField: "memo",
            matchType: "contains",
            pattern: "Tour rule",
          }),
        });
      const existing = await (
        await fetch(`${base}/schedules`, { credentials: "same-origin" })
      ).json();
      if (existing.length > 0) return;
      // A schedule needs a payee (#723).
      const payee = await (
        await fetch(`${base}/payees`, {
          method: "POST",
          credentials: "same-origin",
          headers: H,
          body: JSON.stringify({ name: `Tour landlord ${Date.now()}` }),
        })
      ).json();
      const tpl = await (
        await fetch(`${base}/templates`, {
          method: "POST",
          credentials: "same-origin",
          headers: H,
          body: JSON.stringify({
            name: "Tour rent",
            accountId,
            amount: -50000,
            payeeId: payee.id,
          }),
        })
      ).json();
      await fetch(`${base}/schedules`, {
        method: "POST",
        credentials: "same-origin",
        headers: H,
        body: JSON.stringify({
          templateId: tpl.id,
          unit: "month",
          everyN: 1,
          nextDue: new Date().toISOString().slice(0, 10),
          autoPost: false,
        }),
      });
    },
    { H, accountId },
  );
  const pages: [string, string][] = [
    ["dashboard", "/"],
    ["register", `/transactions?account=${accountId}`],
    ["accounts", "/accounts"],
    ["budget", "/budget"],
    ["reports", "/reports"],
    ["schedules", "/schedules"],
    ["goals", "/goals"],
    ["vehicles", "/vehicles"],
    ["bankSync", "/settings/connections/bank-sync"],
    ["review", "/review"],
    ["settings", "/settings/personalization"],
    ["data", "/settings/wallet"],
    ["payees", "/payees"],
    ["categories", "/categories"],
    ["tags", "/tags"],
    ["templates", "/templates"],
    ["assignments", "/assignments"],
  ];
  const card = page.locator("[data-tour-step]");
  for (const [tour, url] of pages) {
    await test.step(tour, async () => {
      await page.goto(url);
      await page.locator(`[data-tour-replay="${tour}"]`).click();
      await expect(card).toBeVisible();
      // No step left out for want of its element…
      await expect(card).toHaveAttribute("data-tour-skipped", "0");
      const total = Number(
        (await card.getByText(/^\d+ \/ \d+$/).textContent())!.split("/")[1],
      );
      for (let i = 1; i <= total; i++) {
        await expect(card.getByText(`${i} / ${total}`)).toBeVisible();
        // …and none shown centred because its element has no size.
        await expect(card, `${tour} step ${i}`).not.toHaveAttribute(
          "data-tour-centred",
          /.*/,
        );
        await card
          .getByRole("button", { name: i < total ? "Next" : "Done" })
          .click();
      }
      await expect(card).toHaveCount(0);
    });
  }
});
