import { expect, test } from "@playwright/test";

// A transfer is added from the register's add panel, on Transfer, starting
// from the open account (#950); the swap button turns it around, and saving
// posts both legs.
//
// Named "zr-" so it runs after the main journey, whose admin it reuses; it also
// sets itself up when run alone.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

test("a transfer is added from the add panel and swapped", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const ids = await page.evaluate(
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
        title: `Transfer add ${Date.now()}`,
        baseCurrency: "EUR",
      });
      const base = `/api/v1/wallets/${w.id}`;
      const checking = await call("POST", `${base}/accounts`, {
        name: "Checking",
        type: "checking",
      });
      const savings = await call("POST", `${base}/accounts`, {
        name: "Savings",
        type: "savings",
      });
      // Its template outlives it: the account is closed.
      const old = await call("POST", `${base}/accounts`, {
        name: "Old account",
        type: "savings",
        closed: true,
      });
      await call("POST", `${base}/templates`, {
        name: "To the old account",
        isTransfer: true,
        accountId: checking.id,
        toAccountId: old.id,
        amount: -1000,
      });
      await call("POST", `${base}/templates`, {
        name: "From the old account",
        isTransfer: true,
        accountId: old.id,
        toAccountId: savings.id,
        amount: -2000,
      });
      return {
        wallet: w.id as number,
        base,
        checking: checking.id as number,
        savings: savings.id as number,
      };
    },
    { h: H },
  );
  await page.evaluate(
    (id) => localStorage.setItem("cb.currentWalletId", String(id)),
    ids.wallet,
  );
  await page.goto(`/transactions?account=${ids.checking}`);

  await page.getByRole("button", { name: "Add transaction" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByText("Transfer", { exact: true }).click();

  // Payee and category go; From is the open account, To the other one.
  await expect(sheet.getByRole("combobox", { name: "Payee" })).toHaveCount(0);
  const from = sheet.getByRole("combobox", { name: "From account" });
  const to = sheet.getByRole("combobox", { name: "To account" });
  await expect(from).toHaveValue("Checking");
  await expect(to).toHaveValue("Savings");

  await sheet.getByRole("button", { name: "Swap the two accounts" }).click();
  await expect(from).toHaveValue("Savings");
  await expect(to).toHaveValue("Checking");

  await sheet.getByLabel("Amount", { exact: true }).fill("75");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Both legs exist: Savings to Checking, 75.00.
  const legs = await page.evaluate(
    async ({ base, checking }) =>
      (
        await (
          await fetch(`${base}/transactions/register?accountId=${checking}`)
        ).json()
      ).rows as { amount: number; transferId: number | null }[],
    ids,
  );
  expect(legs).toHaveLength(1);
  expect(legs[0].amount).toBe(7500);
  expect(legs[0].transferId).not.toBeNull();

  // A template whose account has been closed leaves To for the reader to pick.
  await page.getByRole("button", { name: "Add transaction" }).click();
  for (const [name, amount] of [
    ["To the old account", /^10[.,]00$/],
    ["From the old account", /^20[.,]00$/],
  ] as const) {
    await sheet.getByRole("button", { name: "Templates" }).click();
    await page.getByRole("menuitem", { name }).click();
    await expect(sheet.getByLabel("Amount", { exact: true })).toHaveValue(
      amount,
    );
    await expect(from).toHaveValue("Checking");
    await expect(to).toHaveValue("");
    await expect(
      sheet.getByRole("button", { name: "Save", exact: true }),
    ).toBeDisabled();
  }

  // The Income shortcut opens on Income, and closes untouched without asking.
  await page.goto("/transactions?new=1&kind=income");
  await expect(
    sheet.getByRole("radio", { name: "Income", exact: true }),
  ).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
