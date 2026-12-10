import { expect, test, type Page } from "@playwright/test";

// The entry sheet, rebuilt to its board (#469), does four things the old one
// did not, and each is the kind that breaks without anything else failing:
//
//   - Enter saves and closes, Shift+Enter saves and adds another;
//   - the amount's sign is a switch inside it, and a + typed in front flips it;
//   - "Save and add another" clears the fields but keeps the date;
//   - with "Keep the fields" ticked, it keeps them all.
//
// Since #819 the payee leads it and takes the focus, picking one fills an
// empty category from the payee, and the amount offers what it cost last time.
//
// Named "zp-" so it runs after the main journey, whose admin it reuses; it also
// sets itself up when run alone.

// Each test makes an account of its own: account names are unique, so a second
// "Sheet probe" is refused, and ?account=undefined quietly opens another one.
async function ready(page: Page, name: string): Promise<number> {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  return page.evaluate(async (name) => {
    const h = {
      "Content-Type": "application/json",
      "X-Requested-With": "XMLHttpRequest",
    };
    const needsSetup = (await (await fetch("/api/v1/setup/status")).json())
      .needsSetup as boolean;
    await fetch(needsSetup ? "/api/v1/setup" : "/api/v1/auth/login", {
      method: "POST",
      credentials: "same-origin",
      headers: h,
      body: JSON.stringify(
        needsSetup
          ? { username: "admin", email: "a@b.com", password: "supersecret1" }
          : { username: "admin", password: "supersecret1" },
      ),
    });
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
      await fetch("/api/v1/wallets", {
        method: "POST",
        credentials: "same-origin",
        headers: h,
        body: JSON.stringify({ title: "Sheet", baseCurrency: "EUR" }),
      });
      wallets = await (
        await fetch("/api/v1/wallets", { credentials: "same-origin" })
      ).json();
    }
    const acc = await (
      await fetch(`/api/v1/wallets/${wallets[0].id}/accounts`, {
        method: "POST",
        credentials: "same-origin",
        headers: h,
        body: JSON.stringify({ name, type: "bank" }),
      })
    ).json();
    return acc.id as number;
  }, name);
}

test("the entry sheet saves on Enter, signs by switch, and adds another", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const accountId = await ready(page, "Sheet probe");
  await page.goto(`/transactions?account=${accountId}`);

  const sheet = page.getByRole("dialog");
  const payee = sheet.getByRole("combobox", { name: "Payee", exact: true });
  const amount = sheet.getByLabel("Amount", { exact: true });
  const memo = sheet.getByLabel("Memo", { exact: true });
  const date = sheet.getByLabel("Date", { exact: true });
  const open = async () => {
    await page.getByRole("button", { name: "Add transaction" }).click();
    await expect(payee).toBeFocused();
  };

  await test.step("a + typed in front makes it income, and Enter saves", async () => {
    await open();
    // The memo waits under More details, which names what it holds.
    const more = sheet.getByRole("button", { name: /^More details/ });
    await expect(more).toContainText("memo, payment, info");
    await more.click();
    await amount.focus();
    await page.keyboard.type("+20");
    await expect(amount).toHaveValue("20");
    await expect(
      sheet.getByRole("button", { name: "Income — switch to expense" }),
    ).toBeVisible();
    await date.fill("2026-03-10");
    await memo.fill("Sheet income");
    await memo.press("Enter");
    await expect(sheet).toHaveCount(0);
    await expect(page.getByText("Sheet income")).toBeVisible();
  });

  await test.step("Shift+Enter saves and adds another: clears the fields, keeps the date", async () => {
    await open();
    // Each button names its key, and its name is still only its label.
    await expect(
      sheet.getByRole("button", { name: "Save", exact: true }),
    ).toHaveAttribute("aria-keyshortcuts", "Enter");
    await expect(
      sheet.getByRole("button", { name: "Save and add another", exact: true }),
    ).toHaveAttribute("aria-keyshortcuts", "Shift+Enter");
    await amount.fill("5");
    await date.fill("2026-03-11");
    await sheet.getByRole("button", { name: /^More details/ }).click();
    await memo.fill("Sheet first");
    await memo.press("Shift+Enter");
    await expect(page.getByText("Sheet first")).toBeVisible();
    await expect(amount).toHaveValue("");
    await expect(memo).toHaveValue("");
    await expect(date).toHaveValue("2026-03-11");
    // A cleared sheet starts again from the payee.
    await expect(payee).toBeFocused();
  });

  await test.step("with Keep the fields ticked, the next one starts as a copy", async () => {
    const keep = sheet.getByRole("button", {
      name: "Keep the fields for the next one",
    });
    await keep.click();
    await expect(keep).toHaveAttribute("aria-pressed", "true");
    await amount.fill("6");
    await memo.fill("Sheet repeated");
    // Ticked, the button says what it will do.
    await sheet
      .getByRole("button", { name: "Save and keep", exact: true })
      .click();
    await expect(page.getByText("Sheet repeated").first()).toBeVisible();
    await expect(amount).toHaveValue("6");
    await expect(memo).toHaveValue("Sheet repeated");
    // What is on the sheet was just saved, so closing it asks nothing. It used
    // to ask "Discard your changes?" here, about changes already saved.
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
  });
});

test("editing a row keeps the splits and tags the register does not load", async ({
  page,
}) => {
  // The register's rows come without splits or tags — the list leaves them out
  // for speed. A sheet seeded from the row alone showed a split with no lines
  // and no tags, and saving it wrote exactly that: the split and the tags gone.
  test.setTimeout(120_000);
  const accountId = await ready(page, "Split probe");
  const { walletId, id } = await page.evaluate(async (accountId) => {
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
    const wallets = await (
      await fetch("/api/v1/wallets", { credentials: "same-origin" })
    ).json();
    const walletId = wallets[0].id as number;
    const base = `/api/v1/wallets/${walletId}`;
    const a = await post(`${base}/categories`, { name: "Split probe A" });
    const b = await post(`${base}/categories`, { name: "Split probe B" });
    const tx = await post(`${base}/transactions`, {
      accountId,
      date: "2026-03-20",
      amount: -900,
      memo: "Split kept",
      tags: ["kept"],
      splits: [
        { categoryId: a.id, amount: -600 },
        { categoryId: b.id, amount: -300 },
      ],
    });
    return { walletId, id: tx.id as number };
  }, accountId);

  await page.goto(`/transactions?account=${accountId}`);
  await page.getByText("Split kept", { exact: true }).dblclick();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByLabel("Memo", { exact: true })).toHaveValue(
    "Split kept",
  );
  await sheet.getByLabel("Memo", { exact: true }).fill("Split still kept");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet).toHaveCount(0);

  const saved = await page.evaluate(
    async ({ walletId, id }) =>
      (
        await fetch(`/api/v1/wallets/${walletId}/transactions/${id}`, {
          credentials: "same-origin",
        })
      ).json(),
    { walletId, id },
  );
  expect(saved.memo).toBe("Split still kept");
  expect(saved.isSplit).toBe(true);
  expect(saved.splits).toHaveLength(2);
  expect(saved.tags).toEqual(["kept"]);
});

test("the sheet draws its fields where Settings puts them", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const accountId = await ready(page, "Layout probe");

  await test.step("moving the date out of view says what it will be", async () => {
    await page.goto("/settings/personalization#entry-fields");
    const card = page.locator("#entry-fields");
    await card
      .getByRole("radiogroup", { name: "Memo" })
      .getByText("In view")
      .click();
    await card
      .getByRole("radiogroup", { name: "Date" })
      .getByText("More details")
      .click();
    await expect(card.getByText("Date is needed to save")).toBeVisible();
  });

  await test.step("the sheet follows, and the status is a select of names", async () => {
    await page.goto(`/transactions?account=${accountId}`);
    await page.getByRole("button", { name: "Add transaction" }).click();
    const sheet = page.getByRole("dialog");
    // In view without opening More details, which a new entry keeps closed.
    await expect(
      sheet.getByRole("button", { name: "More details" }),
    ).toHaveAttribute("aria-expanded", "false");
    await expect(sheet.getByLabel("Memo", { exact: true })).toBeVisible();
    await expect(sheet.getByLabel("Date", { exact: true })).toBeHidden();
    const status = sheet.getByRole("combobox", { name: "Status", exact: true });
    await status.click();
    await page.getByRole("option", { name: "Cleared" }).click();
    await expect(status).toHaveValue("Cleared");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Discard" }).click();
  });

  await test.step("restoring the defaults puts it back", async () => {
    await page.goto("/settings/personalization#entry-fields");
    await page.getByRole("button", { name: "Restore the defaults" }).click();
    await expect(
      page
        .locator("#entry-fields")
        .getByRole("radiogroup", { name: "Date" })
        .getByRole("radio", {
          name: "In view",
        }),
    ).toBeChecked();
  });
});

test("picking a payee fills its category and offers what it cost last time", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const accountId = await ready(page, "Payee probe");
  await page.evaluate(async (accountId) => {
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
    const wallets = await (
      await fetch("/api/v1/wallets", { credentials: "same-origin" })
    ).json();
    const base = `/api/v1/wallets/${wallets[0].id}`;
    const food = await post(`${base}/categories`, { name: "Payee probe food" });
    const shop = await post(`${base}/payees`, {
      name: "Payee probe shop",
      defaultCategoryId: food.id,
    });
    await post(`${base}/transactions`, {
      accountId,
      date: "2026-03-01",
      amount: -6500,
      payeeId: shop.id,
      categoryId: food.id,
    });
  }, accountId);

  await page.goto(`/transactions?account=${accountId}`);
  await page.getByRole("button", { name: "Add transaction" }).click();
  const sheet = page.getByRole("dialog");
  const payee = sheet.getByRole("combobox", { name: "Payee", exact: true });
  await expect(payee).toBeFocused();
  await page.keyboard.type("Payee probe sh");
  await page.getByRole("option", { name: "Payee probe shop" }).click();

  await expect(sheet.getByRole("combobox", { name: /^Category/ })).toHaveValue(
    "Payee probe food",
  );
  await expect(
    sheet.getByText("from the payee", { exact: true }),
  ).toBeVisible();
  // Nothing fills the amount until Use is pressed; Use keeps the sign.
  const amount = sheet.getByLabel("Amount", { exact: true });
  await expect(amount).toHaveValue("");
  await expect(sheet.getByText(/^Last time 65[.,]00/)).toBeVisible();
  await sheet.getByRole("button", { name: /^Use 65[.,]00/ }).click();
  await expect(amount).toHaveValue(/^65[.,]00$/);
  await expect(
    sheet.getByRole("button", { name: "Expense — switch to income" }),
  ).toBeVisible();
});
