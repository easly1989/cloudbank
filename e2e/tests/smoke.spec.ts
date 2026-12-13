import { expect, test, type Page } from "@playwright/test";

// One ordered end-to-end journey against a single fresh instance.
test.describe.configure({ mode: "serial" });

// nav clicks the sidebar link with the given (English) label.
async function nav(page: Page, label: string) {
  await page.getByRole("link", { name: label, exact: true }).click();
}

/**
 * The screens before the app on a 320px phone (#926): no bottom bar, nothing
 * past the edge. Checked here because only a fresh instance shows them.
 */
async function fitsPhone(page: Page) {
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  // The phone's layout, not the desktop's card made narrow: the form fills
  // the screen.
  await expect(page.locator(".mantine-Card-root")).toHaveCount(0);
  await expect(page.locator("[data-phone-bar]")).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => [
        document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
        ...Array.from(document.querySelectorAll<HTMLElement>("main *"))
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && (r.left < -0.5 || r.right > 320.5);
          })
          .map((el) => el.className || el.tagName),
      ]),
    )
    .toEqual([0]);
  await page.setViewportSize(desktop);
  // The desktop's card is back before the form is typed into.
  await expect(page.locator(".mantine-Card-root")).toHaveCount(1);
}

test("full journey: setup → wallet → account → transaction → import → report → backup", async ({
  page,
}) => {
  test.setTimeout(120_000);

  await test.step("first-run setup", async () => {
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Welcome to CloudBank" }),
    ).toBeVisible();
    await fitsPhone(page);
    await page.getByLabel("Username").fill("admin");
    const pw = page.locator('input[type="password"]');
    await pw.first().fill("supersecret1");
    await pw.nth(1).fill("supersecret1");
    await page.getByRole("button", { name: "Create admin account" }).click();
  });

  await test.step("create the first wallet", async () => {
    await expect(
      page.getByRole("heading", { name: "Create your first wallet" }),
    ).toBeVisible();
    await fitsPhone(page);
    await page.getByLabel("Wallet name").fill("Test Wallet");
    await page.getByRole("button", { name: "Create wallet" }).click();
    await expect(page.getByRole("button", { name: /^Wallet/ })).toContainText(
      "Test Wallet",
    );
  });

  await test.step("the overview offers no tour of its own", async () => {
    // A tour runs only from the page's ? (#821): nothing covers the first page.
    await expect(
      page.getByRole("button", { name: "Tour of this page" }),
    ).toBeVisible();
    await expect(page.locator("[data-tour-step]")).toHaveCount(0);
  });

  await test.step("create an account", async () => {
    await nav(page, "Accounts");
    await page.getByRole("button", { name: "Add account" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Account name").fill("Checking");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByTestId("accounts-table")).toContainText("Checking");
  });

  await test.step("add a transaction from the first row of the ledger", async () => {
    await nav(page, "Transactions");
    // The way in is the first line of the register, where the transaction will
    // land; it opens the entry sheet beside the rows.
    await page
      .getByRole("button", { name: /start typing, or press N/ })
      .click();
    const sheet = page.getByRole("dialog");
    await sheet.getByLabel("Date", { exact: true }).fill("2026-02-01");
    await sheet.getByLabel("Amount", { exact: true }).fill("12.50");
    // "Save and add another" keeps the sheet open for the next entry, which
    // is the point of a side panel; "Save" is the one that puts it away.
    await sheet.getByRole("button", { name: "Save", exact: true }).click();
    // The new row shows in the register.
    await expect(page.getByText("2026-02-01")).toBeVisible();
  });

  await test.step("attach a file to the transaction", async () => {
    // Double-click the register row to open its edit form (which hosts the
    // attachments field), upload a file, and confirm it is listed. The upload
    // persists immediately, independently of the form's Save.
    await page.getByText("2026-02-01").first().dblclick();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    // Attachments are among the fields the board does not draw, so they sit
    // under "More details", closed on a row that has none yet.
    await dialog.getByRole("button", { name: "More details" }).click();
    await dialog
      .locator('input[type="file"]')
      .setInputFiles("fixtures/receipt.txt");
    await expect(dialog.getByText("receipt.txt")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  await test.step("enter and cancel the reconcile workflow", async () => {
    // Reconciling is a workflow, not one of the register's two headline
    // actions, so it lives in the header's overflow menu.
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Reconcile" }).click();
    await expect(page.getByLabel("Statement balance")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
  });

  await test.step("import a HomeBank .xhb file", async () => {
    // Import lives under Settings › Wallet › Import
    // (it's wallet-scoped, so it's out of the main nav); deep-link straight to it.
    await page.goto("/settings/wallet/import");
    await page.setInputFiles('input[type="file"]', "fixtures/sample.xhb");
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await expect(page.getByText("Import complete")).toBeVisible();
  });

  await test.step("the import switched to the new wallet", async () => {
    // ImportPage selects the freshly created wallet automatically. The wallet
    // card is in the app's sidebar, and settings is its own screen without one,
    // so leave settings before looking for it.
    await page.goto("/");
    await expect(page.getByRole("button", { name: /^Wallet/ })).toContainText(
      "My Money",
    );
  });

  await test.step("a report renders", async () => {
    await nav(page, "Reports");
    await expect(page.getByRole("tab", { name: "Spending" })).toBeVisible();
    // The answer comes first: the month's spending, before any control.
    await expect(page.getByTestId("spending-total")).toBeVisible();
    // The cash flow draws an ECharts canvas.
    await page.goto("/reports?tab=cashflow&p=all");
    await expect(page.locator("canvas").first()).toBeVisible();
  });

  await test.step("the imported schedule can be posted", async () => {
    await nav(page, "Schedules");
    // Every schedule, with its own menu (#546).
    await page.goto("/schedules?view=list");
    const list = page.getByTestId("schedules-list");
    await list.getByRole("button", { name: "More" }).first().click();
    const postNow = page.getByRole("menuitem", { name: "Post now" });
    await expect(postNow).toBeVisible();
    await postNow.click();
  });

  await test.step("download a wallet backup", async () => {
    // Backup lives under Settings › Wallet › Backup & integrity; deep-link
    // straight to it.
    await page.goto("/settings/wallet/backup");
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download backup" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain("backup");
  });
});
