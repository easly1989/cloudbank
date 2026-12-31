import { expect, test, type Page } from "@playwright/test";

// The ledger is the register's one scroll box, both ways (#839): its header
// and new-entry bands stick to its top, so its vertical scrollbar stays at the
// card's right edge however far the rows are scrolled sideways, and there is
// no second sideways scrollbar. Scrollbars that take room (Windows) are where
// this goes wrong, and headless Chromium hides scrollbars by default, which
// is how it slipped past the suite before (#826): this file turns them back on.
// On a wallet of its own; named "zrj-" so it runs after the main journey,
// whose admin it reuses, and it also sets itself up when run alone.

test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

// A wallet of its own with enough rows for the ledger to scroll, opened on
// the register with the admin's column preferences back to their defaults.
async function openRegister(page: Page) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const ids = await page.evaluate(async (h) => {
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
    const prefs = { ...(me.preferences ?? {}) };
    delete prefs.registerColumnWidths;
    delete prefs.registerColumnOrder;
    delete prefs.registerColumns;
    delete prefs.registerGrowColumn;
    await call("PATCH", "/api/v1/auth/me", {
      preferences: { ...prefs, tutorialSeen: true, tourOffers: false },
    });
    const w = await call("POST", "/api/v1/wallets", {
      title: `Bars ${Date.now()}`,
      baseCurrency: "EUR",
    });
    const base = `/api/v1/wallets/${w.id}`;
    const acc = await call("POST", `${base}/accounts`, {
      name: "Checking",
      type: "bank",
      initialBalance: 100000,
    });
    const today = new Date().toISOString().slice(0, 10);
    for (let i = 0; i < 30; i++) {
      await call("POST", `${base}/transactions`, {
        accountId: acc.id,
        date: today,
        amount: -100 - i,
        memo: `Groceries ${i}`,
      });
    }
    return { wallet: w.id as number, account: acc.id as number };
  }, H);
  await page.evaluate(
    (id) => localStorage.setItem("cb.currentWalletId", String(id)),
    ids.wallet,
  );
  await page.goto(`/transactions?account=${ids.account}`);
  await expect(page.getByText("Groceries 29")).toBeVisible();
}

// How the ledger, its card and its bands measure, with the ledger scrolled
// sideways to `at` (0 to 1 of the way): the scrollbars' room both ways, the
// sideways overflow of ledger and card, where the header and the first row
// start and end (they must line up), and where the last pinned cell of each
// ends (it must stay put at the ledger's visible right edge).
const measure = (page: Page, at = 0) =>
  page.evaluate((at) => {
    const ledger = document.querySelector<HTMLElement>(".cb-ledger")!;
    ledger.scrollLeft = at * (ledger.scrollWidth - ledger.clientWidth);
    const card = ledger.parentElement!;
    const header = ledger.firstElementChild!.firstElementChild!;
    const row = ledger.querySelector("[data-row-id]")!;
    const end = (el: Element) =>
      el.lastElementChild!.getBoundingClientRect().right;
    const start = (el: Element) =>
      el.firstElementChild!.getBoundingClientRect().left;
    const pinEnd = (el: Element) =>
      [...el.querySelectorAll(":scope > .cb-pin")]
        .at(-1)
        ?.getBoundingClientRect().right ?? null;
    const l = ledger.getBoundingClientRect();
    const c = card.getBoundingClientRect();
    return {
      cardScrolls: card.scrollWidth > card.clientWidth,
      vScrolls: ledger.scrollHeight > ledger.clientHeight,
      // The vertical bar's width, and the horizontal one's height.
      vBar: ledger.offsetWidth - ledger.clientWidth,
      hBar: ledger.offsetHeight - ledger.clientHeight,
      overflow: ledger.scrollWidth - ledger.clientWidth,
      // The ledger's right edge (its vertical bar's), and the right edge of
      // what the card shows (inside its border).
      ledgerRight: l.right,
      cardRight: c.left + card.clientLeft + card.clientWidth,
      // Where the rows' visible area ends: the vertical bar's left edge.
      viewRight: l.left + ledger.clientLeft + ledger.clientWidth,
      pinning: ledger.classList.contains("cb-pinning"),
      headerPin: pinEnd(header),
      rowPin: pinEnd(row),
      headerStart: start(header),
      rowStart: start(row),
      headerEnd: end(header),
      rowEnd: end(row),
    };
  }, at);

// The columns line up, and the only scroll box is the ledger.
function expectOneScroller(m: Awaited<ReturnType<typeof measure>>) {
  // Scrollbars take room here, or the test proves nothing.
  expect(m.vBar).toBeGreaterThan(0);
  expect(m.vScrolls).toBe(true);
  expect(m.cardScrolls).toBe(false);
  expect(Math.abs(m.headerStart - m.rowStart)).toBeLessThanOrEqual(1);
  expect(Math.abs(m.headerEnd - m.rowEnd)).toBeLessThanOrEqual(1);
}

// Scrolled sideways to the start, the middle and the end: the vertical bar is
// on screen inside the card, and the pinned cells keep their place at the
// edge of the rows' visible area.
async function expectBarsInView(page: Page) {
  // The actions end the row's inset (18px) short of the rows' visible edge,
  // and scroll timelines move them on the next frame.
  await expect
    .poll(async () => {
      const m = await measure(page, 0);
      const gap = m.viewRight - (m.rowPin ?? 0);
      return m.pinning && gap >= 0 && gap <= 19;
    })
    .toBe(true);
  const first = await measure(page, 0);
  expect(first.overflow).toBeGreaterThan(0);
  // The one sideways bar is the ledger's own.
  expect(first.hBar).toBeGreaterThan(0);
  for (const at of [0, 0.5, 1]) {
    await expect
      .poll(async () => {
        const m = await measure(page, at);
        return Math.abs((m.rowPin ?? 0) - (first.rowPin ?? 0)) <= 1;
      })
      .toBe(true);
    const m = await measure(page, at);
    expectOneScroller(m);
    // The vertical bar is inside what the card shows.
    expect(m.ledgerRight).toBeLessThanOrEqual(m.cardRight + 0.5);
    expect(m.vBar).toBeGreaterThan(0);
    expect(Math.abs((m.headerPin ?? 0) - (m.rowPin ?? 0))).toBeLessThanOrEqual(
      1,
    );
  }
}

// 1100: the ledger is narrower than a row and scrolls sideways itself. 1440
// and 2200: the row fits and its widest column takes the room left.
for (const width of [1100, 1440, 2200]) {
  test(`the register has one scroll box, its bars in view, and aligned columns at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await openRegister(page);
    const m = await measure(page);
    expectOneScroller(m);
    if (width === 1100) await expectBarsInView(page);
    else {
      expect(m.overflow).toBeLessThanOrEqual(0);
      expect(m.hBar).toBe(0);
    }
  });
}

// The pinned cells moved right by the room that came back, which made the row
// wider than the ledger again: the ledger went on scrolling, and the amount and
// balance were off its right edge until the page was opened again.
test("a row that fits again stops scrolling sideways", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 900 });
  await openRegister(page);
  await expectBarsInView(page);
  await measure(page, 0);
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect.poll(async () => (await measure(page)).pinning).toBe(false);
  const m = await measure(page);
  expectOneScroller(m);
  expect(m.overflow).toBeLessThanOrEqual(0);
  expect(m.hBar).toBe(0);
});

// PageDown pages what shows below the bands and keeps the last row seen: the
// browser's own paging counted the bands as shown and skipped the rows under
// them (#839). Rows seen are those whose top is below the bands' bottom and
// whose bottom is above the ledger's visible bottom.
test("PageDown and PageUp skip no row under the bands", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  await openRegister(page);
  const seen = () =>
    page.evaluate(() => {
      const ledger = document.querySelector<HTMLElement>(".cb-ledger")!;
      const top = ledger
        .querySelector(".cb-ledger-bands")!
        .getBoundingClientRect().bottom;
      const l = ledger.getBoundingClientRect();
      const bottom = l.top + ledger.clientTop + ledger.clientHeight;
      return [...ledger.querySelectorAll<HTMLElement>("[data-row-id]")]
        .filter((r) => {
          const b = r.getBoundingClientRect();
          return b.top >= top - 1 && b.bottom <= bottom + 1;
        })
        .map((r) => r.dataset.rowId!)
        .sort((a, b) => {
          const y = (id: string) =>
            ledger
              .querySelector(`[data-row-id="${id}"]`)!
              .getBoundingClientRect().top;
          return y(a) - y(b);
        });
    });
  await page.locator(".cb-ledger").focus();
  const before = await seen();
  expect(before.length).toBeGreaterThan(2);
  await page.keyboard.press("PageDown");
  // The last row seen before is still seen, at the top of the next page.
  await expect
    .poll(async () => (await seen()).includes(before.at(-1)!))
    .toBe(true);
  const after = await seen();
  expect(after[0]).toBe(before.at(-1));
  // And back: the first row seen is the last one seen after PageUp.
  await page.keyboard.press("PageUp");
  await expect.poll(async () => (await seen()).at(-1)).toBe(after[0]);
});

// At 125% scaling a scrollbar is a fraction of a pixel wide in CSS pixels.
test("the register has one scroll box and its bars in view at 125% scaling", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1.25,
  });
  const page = await context.newPage();
  await openRegister(page);
  const m = await measure(page);
  expectOneScroller(m);
  expect(m.overflow).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect.poll(async () => (await measure(page)).pinning).toBe(true);
  await expectBarsInView(page);
  await context.close();
});
