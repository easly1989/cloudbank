import { expect, test, type Page } from "@playwright/test";

// Two things found trying the demo (#474):
//
//   - a split of several lines made the entry sheet taller than the screen, and
//     with its scrollbar hidden nothing said Save was down there;
//   - "reconciled up to here" repeated the status column when nothing was
//     filtered, and vanished under the one filter it would have helped with.
//
// And one reported after (#480): the line showed under a date filter, with the
// reconciled rows on screen, and one line could not say where reconciled rows
// sat among the rest. Now a status filter that hides them draws a line per run.
//
// Named "zr-" so it runs after the main journey, whose admin it reuses; it also
// sets itself up when run alone.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

// Signs in and makes an account of its own; returns the wallet and account ids.
async function ready(
  page: Page,
  name: string,
): Promise<{ wid: number; acc: number }> {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  return page.evaluate(
    async ({ name, h }) => {
      const needsSetup = (await (await fetch("/api/v1/setup/status")).json())
        .needsSetup as boolean;
      await fetch(needsSetup ? "/api/v1/setup" : "/api/v1/auth/login", {
        method: "POST",
        headers: h,
        body: JSON.stringify(
          needsSetup
            ? { username: "admin", email: "a@b.com", password: "supersecret1" }
            : { username: "admin", password: "supersecret1" },
        ),
      });
      await fetch("/api/v1/auth/me", {
        method: "PATCH",
        headers: h,
        body: JSON.stringify({
          preferences: { tutorialSeen: true, tourOffers: false },
        }),
      });
      let wallets = await (await fetch("/api/v1/wallets")).json();
      if (!Array.isArray(wallets) || wallets.length === 0) {
        await fetch("/api/v1/wallets", {
          method: "POST",
          headers: h,
          body: JSON.stringify({ title: "Sheet", baseCurrency: "EUR" }),
        });
        wallets = await (await fetch("/api/v1/wallets")).json();
      }
      const wid = wallets[0].id as number;
      // Account names are unique in a wallet, and a rerun meets its own.
      const res = await fetch(`/api/v1/wallets/${wid}/accounts`, {
        method: "POST",
        headers: h,
        body: JSON.stringify({ name: `${name} ${Date.now()}`, type: "bank" }),
      });
      if (!res.ok)
        throw new Error(`account: ${res.status} ${await res.text()}`);
      return { wid, acc: (await res.json()).id as number };
    },
    { name, h: H },
  );
}

test("Save stays in reach however long a split grows", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  const { acc } = await ready(page, "Split reach");
  await page.goto(`/transactions?account=${acc}`);
  await page.getByRole("button", { name: "Add transaction" }).first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("button", { name: "More details" }).click();
  // The switch's own box sits over its label, so a click lands on the input.
  await sheet
    .getByRole("switch", { name: "Split across categories" })
    .evaluate((el: HTMLElement) => el.click());
  for (let i = 0; i < 4; i++) {
    await sheet.getByRole("button", { name: "Add split line" }).click();
  }

  // The sheet is now taller than the window, and Save is still on screen.
  const tall = await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>(".txnFormContent")!;
    return el.scrollHeight > el.clientHeight;
  });
  expect(tall).toBe(true);
  const save = sheet.getByRole("button", { name: /^Save/ }).last();
  const box = await save.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y + box!.height).toBeLessThanOrEqual(640);
  // And the scroll is not hidden from the reader.
  const bar = await page.evaluate(
    () =>
      getComputedStyle(document.querySelector(".txnFormContent")!)
        .scrollbarWidth,
  );
  expect(bar).not.toBe("none");
});

// Posts transactions to the account: [date, status] pairs.
async function post(
  page: Page,
  wid: number,
  acc: number,
  rows: [string, number][],
): Promise<void> {
  await page.evaluate(
    async ({ wid, acc, rows, h }) => {
      for (const [date, status] of rows) {
        await fetch(`/api/v1/wallets/${wid}/transactions`, {
          method: "POST",
          headers: h,
          body: JSON.stringify({ accountId: acc, date, amount: -1000, status }),
        });
      }
    },
    { wid, acc, rows, h: H },
  );
}

const anyLine = /^\d+ reconciled$|^everything reconciled up to here$/;

test("reconciled lines show only when the status filter hides them", async ({
  page,
}) => {
  const { wid, acc } = await ready(page, "Reconcile line");
  await post(page, wid, acc, [
    ["2026-02-01", 2],
    ["2026-02-10", 0],
    ["2026-02-20", 2],
    ["2026-02-25", 2],
    ["2026-03-01", 0],
  ]);

  // Every status is on screen already: a line would only repeat it.
  await page.goto(`/transactions?account=${acc}`);
  await expect(page.getByText("2026-03-01").first()).toBeVisible();
  await expect(page.getByText(anyLine)).toHaveCount(0);

  // A date filter hides rows, but the reconciled ones it keeps are on screen.
  await page.goto(
    `/transactions?account=${acc}&dp=custom&df=2026-02-15&dt=2026-03-31`,
  );
  await expect(page.getByText("2026-02-25").first()).toBeVisible();
  await expect(page.getByText(anyLine)).toHaveCount(0);

  // Filtered to what is not reconciled: one line for the two rows between the
  // newer row and the older one, and one closing the list, since everything
  // older is reconciled.
  await page.goto(`/transactions?account=${acc}&st=0`);
  const run = page.getByText("2 reconciled", { exact: true });
  const all = page.getByText("everything reconciled up to here");
  await expect(run).toBeVisible();
  await expect(all).toBeVisible();
  await expect(page.getByText("2026-02-20 – 2026-02-25")).toBeVisible();
  // Read again until every one is on screen: a row the register renders anew
  // has no box for a moment.
  await expect
    .poll(async () => {
      const [newer, older, mid, end] = await Promise.all([
        page.getByText("2026-03-01").first().boundingBox(),
        page.getByText("2026-02-10").first().boundingBox(),
        run.boundingBox(),
        all.boundingBox(),
      ]);
      if (!newer || !older || !mid || !end) return "not on screen yet";
      return mid.y > newer.y && mid.y < older.y && end.y > older.y
        ? "in order"
        : "out of order";
    })
    .toBe("in order");
});

test("the last line only says 'everything' when it is true", async ({
  page,
}) => {
  // A cleared row older than the reconciled one: "not reconciled" hides both,
  // so the account is not reconciled all the way down, and the line counts.
  const { wid, acc } = await ready(page, "Reconciled before");
  await post(page, wid, acc, [
    ["2026-02-01", 1],
    ["2026-02-20", 2],
    ["2026-03-01", 0],
  ]);

  await page.goto(`/transactions?account=${acc}&st=0`);
  const line = page.getByText("1 reconciled", { exact: true });
  await expect(line).toBeVisible();
  await expect(page.getByText("everything reconciled up to here")).toHaveCount(
    0,
  );
  await expect
    .poll(async () => {
      const [last, marker] = await Promise.all([
        page.getByText("2026-03-01").first().boundingBox(),
        line.boundingBox(),
      ]);
      if (!last || !marker) return "not on screen yet";
      return marker.y > last.y ? "below" : "above";
    })
    .toBe("below");
});

test("reconciling keeps its rows until Finish, then shows them all", async ({
  page,
}) => {
  const { wid, acc } = await ready(page, "Reconcile rows");
  await post(page, wid, acc, [
    ["2026-02-01", 2],
    ["2026-02-10", 0],
    ["2026-02-20", 1],
    ["2026-03-01", 0],
  ]);
  const row = (date: string) => page.getByText(date, { exact: true }).first();
  const cleared = page
    .getByText("Cleared balance", { exact: true })
    .locator("..");

  await page.goto(`/transactions?account=${acc}&reconcile=1`);
  await expect(row("2026-03-01")).toBeVisible();
  await expect(page.getByRole("switch")).not.toBeChecked();
  await expect(page.getByText("everything reconciled up to here")).toBeVisible();
  await page.getByRole("checkbox", { name: "Select all" }).click();
  await expect(cleared).toContainText(/40[.,]00/);

  // Marked reconciled on the way: it stays, and counts once.
  await row("2026-02-20").click({ button: "right" });
  const reread = page.waitForResponse((r) => r.url().includes("keep="));
  await page.getByRole("menuitem", { name: "Mark reconciled" }).click();
  await reread;
  await expect(page.getByRole("button", { name: "Finish (2)" })).toBeVisible();
  await expect(row("2026-02-20")).toBeVisible();
  await expect(cleared).toContainText(/40[.,]00/);

  // The switch keeps the ticks. Its own box sits over its label.
  const both = page.getByRole("switch", { name: "Show reconciled too" });
  await both.evaluate((el: HTMLElement) => el.click());
  await expect(page.getByText("everything reconciled up to here")).toBeHidden();
  await expect(row("2026-02-01")).toBeVisible();
  await expect(page.getByRole("button", { name: "Finish (2)" })).toBeVisible();
  await both.evaluate((el: HTMLElement) => el.click());
  await expect(page.getByText("everything reconciled up to here")).toBeVisible();

  await page.getByRole("button", { name: "Finish (2)" }).click();
  await expect(cleared).toBeHidden();
  for (const date of ["2026-02-01", "2026-02-10", "2026-02-20", "2026-03-01"])
    await expect(row(date)).toBeVisible();
  await expect(page.getByText(anyLine)).toHaveCount(0);
});
