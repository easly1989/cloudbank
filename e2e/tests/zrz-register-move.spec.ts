import { expect, test, type Locator, type Page } from "@playwright/test";

// A transaction moves to another account: the side of a transfer that went to
// the wrong one while its other side stays reconciled, and a reconciled one with
// another in its place, or without one after a question. One at a time only.
//
// Named "zr-" so it runs after the main journey, whose admin it reuses; it also
// sets itself up when run alone.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

interface Seeded {
  wid: number;
  checking: number;
  savings: number;
  holiday: number;
  names: Record<"checking" | "savings" | "holiday", string>;
}

async function seed(page: Page): Promise<Seeded> {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  return page.evaluate(async (h) => {
    const send = async (path: string, body: unknown, method = "POST") => {
      const r = await fetch(`/api/v1${path}`, {
        method,
        headers: h,
        body: JSON.stringify(body),
      });
      return r.status === 204 ? null : await r.json();
    };
    const get = async (path: string) => (await fetch(`/api/v1${path}`)).json();
    const needsSetup = (await get("/setup/status")).needsSetup as boolean;
    await send(
      needsSetup ? "/setup" : "/auth/login",
      needsSetup
        ? { username: "admin", email: "a@b.com", password: "supersecret1" }
        : { username: "admin", password: "supersecret1" },
    );
    await send(
      "/auth/me",
      { preferences: { tutorialSeen: true, tourOffers: false } },
      "PATCH",
    );
    let wallets = await get("/wallets");
    if (!Array.isArray(wallets) || wallets.length === 0) {
      await send("/wallets", { title: "Move", baseCurrency: "EUR" });
      wallets = await get("/wallets");
    }
    const wid = wallets[0].id as number;
    localStorage.setItem("cb.currentWalletId", String(wid));
    const stamp = Date.now();
    const names = {
      checking: `Checking ${stamp}`,
      savings: `Savings ${stamp}`,
      holiday: `Holiday ${stamp}`,
    };
    const account = async (name: string) =>
      (await send(`/wallets/${wid}/accounts`, { name, type: "bank" }))
        .id as number;
    const checking = await account(names.checking);
    const savings = await account(names.savings);
    const holiday = await account(names.holiday);
    const txn = (memo: string, amount: number, status: number) =>
      send(`/wallets/${wid}/transactions`, {
        accountId: checking,
        date: "2026-11-26",
        memo,
        amount,
        status,
      });
    await txn("Groceries", -4500, 2);
    await txn("Fuel", -4500, 1);
    await txn("Books", -1000, 0);
    await txn("Lunch", -2000, 0);
    // It should have gone to Holiday; the side in Checking is on a statement.
    const transfer = await send(`/wallets/${wid}/transfers`, {
      fromAccountId: checking,
      toAccountId: savings,
      date: "2026-11-25",
      fromAmount: 20000,
    });
    await send(
      `/wallets/${wid}/transactions/${transfer.txnFromId}/status`,
      { status: 2 },
      "PATCH",
    );
    return { wid, checking, savings, holiday, names };
  }, H);
}

const rows = (page: Page, wid: number, account: number) =>
  page.evaluate(
    async ([w, a]) =>
      (
        await (
          await fetch(
            `/api/v1/wallets/${w}/transactions/register?accountId=${a}`,
          )
        ).json()
      ).rows as { memo: string; amount: number; status: number }[],
    [wid, account],
  );

const rowOf = (page: Page, text: string) =>
  page
    .getByLabel("Account ledger")
    .locator("div")
    .filter({ has: page.getByRole("checkbox", { name: /^Select / }) })
    .filter({ hasText: text })
    .last();

const pick = async (page: Page, dialog: Locator, account: string) => {
  await dialog.getByRole("combobox", { name: "Move to" }).click();
  await page.getByRole("option", { name: account }).click();
};

test("the wrong side of a transfer moves, and a reconciled row after another takes its place", async ({
  page,
}) => {
  const s = await seed(page);
  await page.goto(`/transactions?account=${s.savings}`);
  await rowOf(page, s.names.checking).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to account…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(
    `The other side, in ${s.names.checking}, stays reconciled`,
  );
  await pick(page, dialog, s.names.holiday);
  await dialog.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.getByText(`Moved to ${s.names.holiday}`)).toBeVisible();
  expect(await rows(page, s.wid, s.savings)).toHaveLength(0);
  expect(await rows(page, s.wid, s.holiday)).toMatchObject([
    { amount: 20000, status: 0 },
  ]);
  await page.getByRole("button", { name: `Open ${s.names.holiday}` }).click();
  await expect(rowOf(page, s.names.checking)).toBeVisible();

  await page.goto(`/transactions?account=${s.checking}`);
  await rowOf(page, "Groceries").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to account…" }).click();
  await expect(dialog).toContainText("This transaction is reconciled");
  await pick(page, dialog, s.names.savings);
  await dialog.getByRole("radio", { name: /^Fuel/ }).click();
  await dialog.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.getByText(`Moved to ${s.names.savings}`)).toBeVisible();
  const status = Object.fromEntries(
    (await rows(page, s.wid, s.checking)).map((r) => [r.memo, r.status]),
  );
  expect(status).toMatchObject({ Fuel: 2, Books: 0, Lunch: 0 });
  expect(status).not.toHaveProperty("Groceries");
  // Nobody has checked it against the statement of its new account.
  expect(await rows(page, s.wid, s.savings)).toMatchObject([
    { memo: "Groceries", status: 1 },
  ]);

  // Fuel is reconciled now, and nothing else is for its amount.
  await rowOf(page, "Fuel").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to account…" }).click();
  const move = page.getByRole("dialog", { name: "Move transaction" });
  await pick(page, move, s.names.savings);
  const ask = page.getByRole("dialog", {
    name: `Break the reconciled balance of ${s.names.checking}?`,
  });
  await move.getByRole("button", { name: "Move", exact: true }).click();
  // Escape answers the question only: the window under it stays, as it was.
  await expect(ask).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(ask).toBeHidden();
  await expect(move).toContainText(s.names.savings);
  expect(await rows(page, s.wid, s.savings)).toHaveLength(1);
  await move.getByRole("button", { name: "Move", exact: true }).click();
  await ask.getByRole("button", { name: "Move anyway" }).click();
  await expect(move).toBeHidden();
  const moved = await rows(page, s.wid, s.savings);
  expect(moved.map((r) => [r.memo, r.status]).sort()).toEqual([
    ["Fuel", 1],
    ["Groceries", 1],
  ]);
});

test("on a phone the buttons are at the foot, and picked rows cannot be moved", async ({
  page,
}) => {
  const s = await seed(page);
  await page.goto(`/transactions?account=${s.checking}`);
  await rowOf(page, "Books").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to account…" }).click();
  await page.setViewportSize({ width: 375, height: 812 });
  const dialog = page.getByRole("dialog");
  for (const name of ["Cancel", "Move"]) {
    const box = await dialog
      .getByRole("button", { name, exact: true })
      .boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(375);
    expect(box!.y + box!.height).toBeGreaterThan(740);
    expect(box!.y + box!.height).toBeLessThanOrEqual(812);
  }
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect(await rows(page, s.wid, s.savings)).toHaveLength(1);

  await page.setViewportSize({ width: 1280, height: 720 });
  for (const memo of ["Books", "Lunch"])
    await rowOf(page, memo).locator(".cb-row-select").click();
  await rowOf(page, "Books").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Duplicate" })).toBeVisible();
  await expect(page.getByText("Move to account…")).toHaveCount(0);
});
