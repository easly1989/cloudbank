import { expect, test, type Locator, type Page } from "@playwright/test";

// A reconciled transaction the page cannot see, or does not know of yet: the
// other side of a transfer, and a row reconciled after it was shown. The server
// counts them, the page asks once, and a no changes nothing.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

const api = (page: Page, method: string, path: string, body?: unknown) =>
  page.evaluate(
    async ({ method, path, body, h }) => {
      const res = await fetch(`/api/v1${path}`, {
        method,
        headers: h,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, json: text ? JSON.parse(text) : null };
    },
    { method, path, body, h: H },
  );

test("asks about a reconciled transaction the page does not show", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const { needsSetup } = (await api(page, "GET", "/setup/status")).json;
  await api(
    page,
    "POST",
    needsSetup ? "/setup" : "/auth/login",
    needsSetup
      ? { username: "admin", email: "a@b.com", password: "supersecret1" }
      : { username: "admin", password: "supersecret1" },
  );
  await api(page, "PATCH", "/auth/me", {
    preferences: { tutorialSeen: true, tourOffers: false },
  });
  let wallets = (await api(page, "GET", "/wallets")).json;
  if (!wallets?.length) {
    await api(page, "POST", "/wallets", {
      title: "Elsewhere",
      baseCurrency: "EUR",
    });
    wallets = (await api(page, "GET", "/wallets")).json;
  }
  const w = `/wallets/${wallets[0].id}`;
  await page.evaluate(
    (id) => localStorage.setItem("cb.currentWalletId", String(id)),
    wallets[0].id,
  );
  const run = Date.now();
  const account = async (name: string) =>
    (await api(page, "POST", `${w}/accounts`, { name, type: "bank" })).json
      .id as number;
  const here = await account(`Everyday ${run}`);
  const there = await account(`Savings ${run}`);
  const transfer = (
    await api(page, "POST", `${w}/transfers`, {
      fromAccountId: here,
      toAccountId: there,
      date: "2026-01-10",
      fromAmount: 5000,
      memo: "Rainy day",
    })
  ).json;
  const status = (id: number, to: number) =>
    api(page, "PATCH", `${w}/transactions/${id}/status`, { status: to });
  await status(transfer.txnToId, 2);
  const plain = (
    await api(page, "POST", `${w}/transactions`, {
      accountId: here,
      date: "2026-01-11",
      amount: -1000,
      memo: "Bakery",
    })
  ).json;

  await page.goto(`/transactions?account=${here}`);
  const question = (title: string) =>
    page.getByRole("dialog", { name: title, exact: true });

  // Its other side is reconciled: asked before the sheet opens, and not again.
  await page.getByText("Rainy day").first().dblclick();
  const edit = question("Edit a reconciled transaction?");
  await expect(edit).toContainText(`in Savings ${run}, is reconciled`);
  await expect(edit.getByRole("button", { name: "Cancel" })).toBeFocused();
  await edit.getByRole("button", { name: "Edit anyway" }).click();
  const memo = page.getByRole("textbox", { name: "Memo" });
  await memo.fill("Rainy days");
  const saved = page.waitForResponse(
    (r) => r.url().includes("/transfers/") && r.request().method() === "PATCH",
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByText("Rainy days").first()).toBeVisible();
  await expect(edit).toBeHidden();

  // One question for the delete, and a no keeps both sides.
  await page.getByText("Rainy days").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const remove = question("Delete a reconciled transaction?");
  await expect(remove).toContainText(`The one in Savings ${run} is reconciled`);
  await remove.getByRole("button", { name: "Cancel" }).click();
  await expect(remove).toBeHidden();
  expect(
    (await api(page, "GET", `${w}/transactions/${transfer.txnToId}`)).status,
  ).toBe(200);

  // Reconciled somewhere else since it was shown: the server refuses, the page
  // asks, and only a yes takes it out of reconciled.
  const now = async () =>
    (await api(page, "GET", `${w}/transactions/${plain.id}`)).json.status;
  const clear = async () => {
    await page.getByText("Bakery").first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Mark cleared" }).click();
  };
  await status(plain.id, 2);
  await clear();
  await edit.getByRole("button", { name: "Cancel" }).click();
  await expect(edit).toBeHidden();
  expect(await now()).toBe(2);
  await clear();
  await edit.getByRole("button", { name: "Edit anyway" }).click();
  await expect.poll(now).toBe(1);

  // Reconciled while its edit is open: Escape leaves the sheet as it is, and a
  // yes saves the memo without taking the row out of reconciled.
  await page.getByText("Bakery").first().dblclick();
  await memo.fill("Bakery bread");
  await status(plain.id, 2);
  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.click();
  await expect(edit).toContainText("Edit it anyway?");
  await page.keyboard.press("Escape");
  await expect(edit).toBeHidden();
  await expect(memo).toHaveValue("Bakery bread");
  await expect(save).toBeFocused();
  await save.click();
  await edit.getByRole("button", { name: "Edit anyway" }).click();
  await expect(page.getByText("Bakery bread").first()).toBeVisible();
  expect(await now()).toBe(2);

  // After a no, the button that was pressed has the focus again. Two reconciled
  // rows: with one, the merge keeps what is reconciled and does not ask.
  const twin = await api(page, "POST", `${w}/transactions`, {
    accountId: here,
    date: "2026-01-11",
    amount: -1000,
    memo: "Bakery twin",
    status: 2,
  });
  expect(twin.status).toBe(201);
  await page.reload();
  const no = async (asked: string, pressed: Locator, key: string) => {
    await pressed.focus();
    await page.keyboard.press("Enter");
    await expect(
      question(asked).getByRole("button", { name: "Cancel" }),
    ).toBeFocused();
    await page.keyboard.press(key);
    await expect(question(asked)).toBeHidden();
    await expect(pressed).toBeFocused();
  };
  const ticks = page.getByRole("checkbox", { name: /^Select .*2026-01-11/ });
  await expect(ticks).toHaveCount(2);
  for (const tick of await ticks.all()) await tick.click({ force: true });
  await page.getByRole("button", { name: "Merge", exact: true }).click();
  const merge = page
    .getByRole("dialog", { name: "Merge 2 rows" })
    .getByRole("button", { name: "Merge", exact: true });
  await no("Merge a reconciled transaction?", merge, "Escape");
  await no("Merge a reconciled transaction?", merge, "Enter");
  await page.keyboard.press("Escape");
  await expect(merge).toBeHidden();

  await page.getByRole("button", { name: /^Edit…|^Edit\.\.\./ }).click();
  const apply = page.getByRole("button", { name: "Apply", exact: true });
  await no("Edit reconciled transactions?", apply, "Escape");
  await no("Edit reconciled transactions?", apply, "Enter");

  await api(page, "POST", `${w}/transactions`, {
    accountId: here,
    date: "2099-01-01",
    amount: -100,
    status: 2,
  });
  await page.goto("/settings/wallet/backup");
  await page.getByRole("button", { name: "Run check" }).click();
  const fix = page.getByRole("button", { name: "Fix", exact: true });
  await no("Change reconciled transactions?", fix, "Escape");
  await no("Change reconciled transactions?", fix, "Enter");
});
