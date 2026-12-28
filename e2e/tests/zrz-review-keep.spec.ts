import { expect, test, type Locator, type Page } from "@playwright/test";

// Review's "Keep this" (#999). Two ordinary rows open the merge window, which
// keeps what is reconciled and can be undone. A transfer cannot be merged: the
// page asks first, and the button is off when a reconciled row would go.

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

// Signs in, setting the server up when run alone; the wallet's path.
async function signIn(page: Page) {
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
      title: "Review",
      baseCurrency: "EUR",
    });
    wallets = (await api(page, "GET", "/wallets")).json;
  }
  await page.evaluate(
    (id) => localStorage.setItem("cb.currentWalletId", String(id)),
    wallets[0].id,
  );
  return `/wallets/${wallets[0].id}`;
}

const account = async (page: Page, w: string, name: string) =>
  (await api(page, "POST", `${w}/accounts`, { name, type: "bank" })).json
    .id as number;

// The pair's card, and the button that keeps its row of a date.
const pair = (page: Page) => page.locator('[id^="pair-"]');
async function keep(card: Locator, date: string) {
  const dates = card.getByText(/^2026-03-\d\d$/);
  await expect(dates).toHaveCount(2);
  const side = (await dates.allTextContents()).indexOf(date);
  return card.getByRole("button", { name: "Keep this" }).nth(side);
}

test("Keep this merges two rows, keeps what is reconciled, and can be undone", async ({
  page,
}) => {
  const w = await signIn(page);
  const run = Date.now();
  const acc = await account(page, w, `Keep ${run}`);
  const hand = (
    await api(page, "POST", `${w}/transactions`, {
      accountId: acc,
      date: "2026-03-02",
      amount: -3917,
      memo: "gym",
      info: "card 1234",
      paymentMode: 6,
      status: 2,
    })
  ).json;
  const ref = `e2e-keep:${run}`;
  await api(page, "POST", `${w}/import/commit`, {
    accountId: acc,
    rows: [
      { date: "2026-03-10", amount: -3917, memo: "CITY GYM", importRef: ref },
    ],
  });
  const rows = async () =>
    (await api(page, "GET", `${w}/transactions?accountId=${acc}`)).json
      .transactions as {
      id: number;
      date: string;
      memo: string;
      status: number;
    }[];
  expect(await rows()).toHaveLength(2);

  await page.goto(`/review?account=${acc}`);
  await expect(pair(page)).toHaveCount(1);
  const bank = await keep(pair(page), "2026-03-10");
  await bank.click();

  const dialog = page.getByRole("dialog", { name: "Merge 2 rows" });
  await expect(
    dialog.getByRole("radio", { name: "1 · Memo: CITY GYM" }),
  ).toBeChecked();
  // The date is the reconciled row's, and not a choice.
  await expect(dialog.getByRole("radiogroup", { name: "Date" })).toHaveCount(0);
  await expect(dialog).toContainText("because that row is reconciled");
  await expect(dialog.getByTestId("merge-result")).toContainText("2026-03-02");

  // Nothing is written before Merge, and closing gives the focus back.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(bank).toBeFocused();
  expect(await rows()).toHaveLength(2);

  await page.keyboard.press("Enter");
  // What only the other one has comes from it, and is there to change.
  for (const name of ["Info / check no.: card 1234", "Payment: Debit card"])
    await expect(
      dialog.getByRole("radio", { name: `2 · ${name}` }),
    ).toBeChecked();
  // On a low window the buttons are in view, and the focus never stops under them
  // or under the title. The result takes it, to be scrolled sideways.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 480 });
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeInViewport({
    ratio: 1,
  });
  const stops: string[] = [];
  for (const key of ["Tab", "Shift+Tab"])
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press(key);
      const { name, clear } = await page.evaluate(() => {
        const at = document.activeElement!;
        const box = at.getBoundingClientRect();
        return {
          name: `${at.ariaLabel ?? at.textContent}`,
          clear: [box.top + 2, box.bottom - 2].every((y) =>
            at.contains(document.elementFromPoint(box.left + 20, y)),
          ),
        };
      });
      expect(clear, `${key}: ${name}`).toBe(true);
      stops.push(name);
    }
  expect(stops).toContain("Result");
  await page.setViewportSize(size);
  // The reconciled one gets another memo: asked first, and a no merges nothing.
  const merge = dialog.getByRole("button", { name: "Merge", exact: true });
  const ask = page.getByRole("dialog", {
    name: "Merge a reconciled transaction?",
  });
  await merge.click();
  await expect(ask).toContainText("One of the two transactions is reconciled.");
  await page.keyboard.press("Escape");
  await expect(ask).toBeHidden();
  await expect(merge).toBeFocused();
  expect(await rows()).toHaveLength(2);
  await merge.click();
  await ask.getByRole("button", { name: "Merge anyway" }).click();
  await expect(page.getByText(/^Rows merged: /)).toBeVisible();
  const merged = await rows();
  expect(merged).toHaveLength(1);
  expect(merged[0]).toMatchObject({
    date: "2026-03-02",
    memo: "CITY GYM",
    status: 2,
  });
  // It is the bank's row, with what only the other one had.
  expect(
    (await api(page, "GET", `${w}/transactions/${merged[0].id}`)).json,
  ).toMatchObject({ importRef: ref, info: "card 1234", paymentMode: 6 });

  await page.getByRole("button", { name: "Undo merge" }).click();
  await expect(page.getByText("Merge undone")).toBeVisible();
  await expect(pair(page)).toHaveCount(1);
  expect((await rows()).map((r) => r.id)).toContain(hand.id);
});

test("Keep this on a transfer asks first, and is off when a reconciled row would go", async ({
  page,
}) => {
  const w = await signIn(page);
  const run = Date.now();
  const here = await account(page, w, `Everyday ${run}`);
  const there = await account(page, w, `Savings ${run}`);
  const transfer = async (date: string) =>
    (
      await api(page, "POST", `${w}/transfers`, {
        fromAccountId: here,
        toAccountId: there,
        date,
        fromAmount: 20000,
        memo: "savings",
      })
    ).json as { id: number; txnFromId: number; txnToId: number };
  const first = await transfer("2026-03-02");
  const second = await transfer("2026-03-05");
  const there2 = `${w}/transactions/${second.txnToId}`;

  await page.goto(`/review?account=${here}`);
  // The two sides are a pair in each account; this one is the first account's.
  const card = page.locator(
    `[id="pair-${[first.txnFromId, second.txnFromId].sort((a, b) => a - b).join("-")}"]`,
  );
  const button = await keep(card, "2026-03-02");
  await button.click();
  const ask = page.getByRole("dialog", {
    name: "Keep this one and delete the other?",
  });
  await expect(ask).toContainText("the transfer of 2026-03-05");
  await expect(ask).toContainText(`the other side, in Savings ${run}`);
  await expect(ask).toContainText("It cannot be undone.");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toBeHidden();
  expect((await api(page, "GET", there2)).status).toBe(200);

  // Its other side is reconciled since: the server refuses, and the page shows
  // why the button is off, with the way to that row.
  await api(page, "PATCH", `${there2}/status`, { status: 2 });
  await button.click();
  await ask.getByRole("button", { name: "Delete the other" }).click();
  await expect(button).toHaveAttribute("aria-disabled", "true");
  expect((await api(page, "GET", there2)).status).toBe(200);
  const notice = card.getByRole("note");
  await expect(notice).toContainText(`in Savings ${run}, which is reconciled`);
  await expect(button).toHaveAccessibleDescription(/which is reconciled/);
  await expect(notice.getByRole("link")).toHaveAttribute(
    "href",
    `/transactions?account=${there}&txn=${second.txnToId}`,
  );

  // The other way round is fine: the first transfer goes, on both sides.
  await (await keep(card, "2026-03-05")).click();
  await ask.getByRole("button", { name: "Delete the other" }).click();
  await expect(card).toHaveCount(0);
  for (const id of [first.txnFromId, first.txnToId])
    expect((await api(page, "GET", `${w}/transactions/${id}`)).status).toBe(
      404,
    );
});
