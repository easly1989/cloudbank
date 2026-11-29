import { expect, test } from "@playwright/test";

// The bell shows an overdue bill (#807). The stored bill reminders come from a
// daily job, so a bill that went overdue since it last ran left the bell saying
// "Nothing new" while Schedules showed it. The bell now works it out as
// Schedules does.
//
// Named "zrv-" so it runs after the main journey, whose admin it reuses; it also
// sets itself up when run alone. The bill is in a wallet of its own.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

const civil = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

test("an overdue bill shows in the bell and opens Schedules", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const late = new Date();
  late.setDate(late.getDate() - 3);
  const name = `Energy ${Date.now()}`;
  const walletId = await page.evaluate(
    async ({ H, name, lateDate }) => {
      const post = async (url: string, body: unknown) =>
        (
          await fetch(url, {
            method: "POST",
            headers: H,
            body: JSON.stringify(body),
          })
        ).json();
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
          locale: "en",
          preferences: { tutorialSeen: true, tourOffers: false },
        }),
      });
      const w = await post("/api/v1/wallets", {
        title: `Bell ${Date.now()}`,
        baseCurrency: "EUR",
      });
      const base = `/api/v1/wallets/${w.id}`;
      const acc = await post(`${base}/accounts`, {
        name: "Checking",
        type: "bank",
      });
      const payee = await post(`${base}/payees`, { name });
      const tpl = await post(`${base}/templates`, {
        name,
        accountId: acc.id,
        amount: -7800,
        payeeId: payee.id,
      });
      await post(`${base}/schedules`, {
        templateId: tpl.id,
        unit: "month",
        everyN: 1,
        nextDue: lateDate,
        autoPost: false,
      });
      return w.id as number;
    },
    { H, name, lateDate: civil(late) },
  );
  await page.evaluate(
    (id) => localStorage.setItem("cb.currentWalletId", String(id)),
    walletId,
  );
  await page.goto("/accounts");

  const bell = page.getByRole("button", { name: /1 bill is overdue/ });
  await expect(bell).toBeVisible();
  await bell.click();
  const row = page.getByTestId("bell-overdue");
  await expect(row).toContainText("1 bill is overdue");
  await expect(row).toContainText(name);
  await expect(page.getByText("Nothing new")).toHaveCount(0);
  await row.click();
  await expect(page).toHaveURL(/\/schedules/);
});
