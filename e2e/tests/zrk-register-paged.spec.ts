import { expect, test } from "@playwright/test";

// The register in pages (#845), behind its switch: it asks for the pages on
// screen plus a margin, draws a placeholder where a page has not arrived, and
// sends the filters to the server. Named "zrk-" so it runs after the main
// journey, whose admin it reuses; it also sets itself up alone.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};
const CREDENTIALS = { username: "admin", password: "supersecret1" };
// More than two pages of 200, so the last rows are on a page of their own.
const ROWS = 450;

test.use({ viewport: { width: 1440, height: 1000 } });

test("the paged register loads its pages as it scrolls", async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => localStorage.setItem("cb.pagedRegister", "1"));
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const ids = await page.evaluate(
    async ([h, creds, rows]) => {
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
        needsSetup ? { ...creds, email: "a@b.com" } : creds,
      );
      const me = await call("GET", "/api/v1/auth/me");
      await call("PATCH", "/api/v1/auth/me", {
        preferences: {
          ...me.preferences,
          tutorialSeen: true,
          tourOffers: false,
        },
      });
      const w = await call("POST", "/api/v1/wallets", {
        title: `Paged ${Date.now()}`,
        baseCurrency: "EUR",
      });
      const a = await call("POST", `/api/v1/wallets/${w.id}/accounts`, {
        name: "Current",
        type: "bank",
      });
      // One row a day, so "Paged row 450" is the newest and "Paged row 001"
      // the oldest; posted a few at a time.
      const day = (n: number) =>
        new Date(Date.UTC(2024, 0, 1) + n * 86_400_000)
          .toISOString()
          .slice(0, 10);
      for (let n = 1; n <= rows; n += 25) {
        await Promise.all(
          Array.from({ length: Math.min(25, rows - n + 1) }, (_, k) =>
            call("POST", `/api/v1/wallets/${w.id}/transactions`, {
              accountId: a.id,
              date: day(n + k),
              amount: -100,
              memo: `Paged row ${String(n + k).padStart(3, "0")}`,
            }),
          ),
        );
      }
      return { wallet: w.id as number, account: a.id as number };
    },
    [H, CREDENTIALS, ROWS] as const,
  );
  await page.evaluate(
    (id) => localStorage.setItem("cb.currentWalletId", String(id)),
    ids.wallet,
  );

  const register = (offset: number) => (url: URL) =>
    url.pathname.endsWith("/transactions/register") &&
    url.searchParams.get("accountId") === String(ids.account) &&
    url.searchParams.get("offset") === String(offset);

  const ledger = page.getByRole("region", { name: "Account ledger" });
  const placeholders = ledger.locator('[aria-busy="true"]');

  await test.step("the first page, not the whole account", async () => {
    const first = page.waitForRequest((r) => register(0)(new URL(r.url())));
    await page.goto(`/transactions?account=${ids.account}`);
    expect(new URL((await first).url()).searchParams.get("limit")).toBe("200");
    await expect(ledger).toContainText("Paged row 450");
    await expect(ledger).toContainText("Paged row 449");
  });

  await test.step("a page on its way is a placeholder, then its rows", async () => {
    // The last page waits until the placeholder has been seen.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route(register(400), async (route) => {
      await held;
      await route.continue();
    });
    await ledger.focus();
    await page.keyboard.press("End");
    await expect(placeholders.first()).toBeVisible();
    await expect(placeholders.first()).toContainText(
      "Loading this transaction…",
    );
    release();
    await expect(ledger).toContainText("Paged row 001");
    await expect(ledger).toContainText("Paged row 010");
    await expect(placeholders).toHaveCount(0);
    await page.unroute(register(400));
  });

  await test.step("a sort is the server's, and starts at the top", async () => {
    const byDate = page
      .getByRole("button", { name: "Sort by this column" })
      .filter({ hasText: "Date" });
    const sorted = page.waitForRequest(
      (r) =>
        register(0)(new URL(r.url())) &&
        new URL(r.url()).searchParams.get("sort") === "date",
    );
    await byDate.click();
    await sorted;
    // Oldest first, from the first page, though the ledger was at its end.
    await expect(ledger.getByText(/^Paged row \d{3}$/).first()).toHaveText(
      "Paged row 001",
    );
    // Back to the register's own order: the sort is a saved preference.
    await byDate.click();
    await byDate.click();
    await expect(ledger.getByText(/^Paged row \d{3}$/).first()).toHaveText(
      "Paged row 450",
    );
  });

  // Every row of the ledger, asked for only when the loaded rows cannot say (#846).
  const everyRow = (url: URL) =>
    url.pathname.endsWith("/transactions/register/selection") &&
    url.searchParams.get("accountId") === String(ids.account);
  // The selection bar: the count, then what the rows come to.
  const bar = (count: number) =>
    page.getByText(`${count} selected`).locator("..");

  await test.step("a Shift range reaches rows that are not loaded", async () => {
    // Row 445 is near the top; at the end, its page is no longer loaded.
    await ledger.getByText("Paged row 445").click({ modifiers: ["Control"] });
    await expect(bar(1)).toBeVisible();
    await ledger.focus();
    await page.keyboard.press("End");
    await expect(ledger).toContainText("Paged row 010");
    await expect(ledger).not.toContainText("Paged row 445");
    // The row picked is still counted, though it is not loaded any more.
    await expect(bar(1)).toContainText(/1[.,]00/);
    const asked = page.waitForRequest((r) => everyRow(new URL(r.url())));
    await ledger.getByText("Paged row 010").click({ modifiers: ["Shift"] });
    await asked;
    // Rows 445 down to 010: 436 of them, at -1.00 each.
    await expect(bar(436)).toContainText(/436[.,]00/);
    await bar(436).getByRole("button", { name: "Clear" }).click();
  });

  // The row's own checkbox, found from its note.
  const box = (note: string) =>
    ledger
      .getByText(note)
      .locator("xpath=ancestor::div[.//input[@type='checkbox']][1]")
      .getByRole("checkbox", { name: "Select row" });

  await test.step("so does a Shift click on a checkbox", async () => {
    await ledger.focus();
    await page.keyboard.press("Home");
    await box("Paged row 445").click();
    await page.keyboard.press("End");
    await expect(ledger).toContainText("Paged row 010");
    const asked = page.waitForRequest((r) => everyRow(new URL(r.url())));
    await box("Paged row 010").click({ modifiers: ["Shift"] });
    await asked;
    await expect(bar(436)).toContainText(/436[.,]00/);
    await bar(436).getByRole("button", { name: "Clear" }).click();
  });

  await test.step("two rows pages apart can be merged", async () => {
    await ledger.focus();
    await page.keyboard.press("Home");
    await ledger.getByText("Paged row 450").click({ modifiers: ["Control"] });
    await page.keyboard.press("End");
    await ledger.getByText("Paged row 001").click({ modifiers: ["Control"] });
    await expect(bar(2)).toContainText(/2[.,]00/);
    await expect(
      bar(2).getByRole("button", { name: "Merge", exact: true }),
    ).toBeVisible();
    await bar(2).getByRole("button", { name: "Clear" }).click();
  });

  await test.step("select all takes every row, loaded or not", async () => {
    const asked = page.waitForRequest((r) => everyRow(new URL(r.url())));
    const all = page.getByRole("checkbox", { name: "Select all" });
    await all.click();
    await asked;
    await expect(bar(450)).toContainText(/450[.,]00/);
    await expect(all).toBeChecked();
    await bar(450).getByRole("button", { name: "Clear" }).click();
  });

  await test.step("reconcile counts the rows that are not loaded", async () => {
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Reconcile" }).click();
    await page.getByRole("checkbox", { name: "Select all" }).click();
    await expect(
      page.getByText("Cleared balance", { exact: true }).locator(".."),
    ).toContainText(/450[.,]00/);
    await page.getByLabel("Statement balance").fill("-450");
    await expect(
      page.getByText("Difference", { exact: true }).locator(".."),
    ).toContainText(/(^|[^\d])0[.,]00/);
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByLabel("Statement balance")).toBeHidden();
  });

  await test.step("a search is answered by the server", async () => {
    // Which pages the search asks for: a new search starts at its own top.
    const offsets: string[] = [];
    page.on("request", (r) => {
      const url = new URL(r.url());
      if (
        register(Number(url.searchParams.get("offset")))(url) &&
        url.searchParams.has("q")
      )
        offsets.push(url.searchParams.get("offset")!);
    });
    const asked = page.waitForRequest(
      (r) =>
        register(0)(new URL(r.url())) &&
        new URL(r.url()).searchParams.get("q") === "Paged row 12",
    );
    await page
      .getByRole("textbox", { name: "Search the register" })
      .fill("Paged row 12");
    await asked;
    // Rows 120 to 129: ten of them, and the 321 newer ones are hidden.
    await expect(ledger).toContainText("Paged row 129");
    await expect(ledger).toContainText("Paged row 120");
    await expect(ledger).not.toContainText("Paged row 450");
    await expect(
      page.getByText("321 newer transactions are hidden by this filter"),
    ).toBeVisible();
    // The server's count is the ledger's length: ten rows, none still loading.
    await expect(ledger.getByRole("button", { name: "Edit" })).toHaveCount(10);
    await expect(placeholders).toHaveCount(0);
    expect(new Set(offsets)).toEqual(new Set(["0"]));
  });

  // Each row's id, by its note, as the server has them.
  const idOf = async (note: string) =>
    page.evaluate(
      async ([wallet, account, memo]) => {
        const r = await fetch(
          `/api/v1/wallets/${wallet}/transactions/register?accountId=${account}`,
        );
        const rows = (await r.json()).rows as { id: number; memo: string }[];
        return rows.find((x) => x.memo === memo)!.id;
      },
      [ids.wallet, ids.account, note] as const,
    );
  const position = (url: URL) =>
    url.pathname.endsWith("/transactions/register/position") &&
    url.searchParams.get("accountId") === String(ids.account);

  await test.step("a link to a row on a page not loaded lands on it", async () => {
    // Row 050 is the 401st, on the third page: the first page does not hold it.
    const id = await idOf("Paged row 050");
    const asked = page.waitForRequest(
      (r) =>
        position(new URL(r.url())) &&
        new URL(r.url()).searchParams.get("transactionId") === String(id),
    );
    await page.goto(`/transactions?account=${ids.account}&txn=${id}`);
    await asked;
    await expect(ledger.locator(".cb-row-landed")).toContainText(
      "Paged row 050",
    );
  });

  await test.step("the cursor keeps its place while its page is not loaded", async () => {
    await ledger.focus();
    await page.keyboard.press("Home");
    await expect(ledger).toContainText("Paged row 450");
    // Scrolled to the end by hand: the cursor's page goes, the cursor stays.
    await ledger.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(ledger).toContainText("Paged row 001");
    await expect(ledger).not.toContainText("Paged row 450");
    await page.keyboard.press("ArrowDown");
    await expect(ledger).toContainText("Paged row 449");
    await page.keyboard.press("Enter");
    const memo = page.getByRole("dialog").getByLabel("Memo", { exact: true });
    await expect(memo).toHaveValue("Paged row 449");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  await test.step("a row never loaded is merged", async () => {
    // Row 004's page is held, so the row is only ever known from the
    // server's list of every row: picked, it opens the merge dialog all the
    // same, which finds its likely matches (rows 001 to 007, none loaded).
    const search = (url: URL) =>
      register(0)(url) && url.searchParams.get("q") === "Paged row 004";
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let holding!: () => void;
    const reached = new Promise<void>((r) => (holding = r));
    await page.route(search, async (route) => {
      holding();
      await held;
      await route.continue();
    });
    await page
      .getByRole("textbox", { name: "Search the register" })
      .fill("Paged row 004");
    await reached;
    const asked = page.waitForRequest((r) => everyRow(new URL(r.url())));
    await page.getByRole("checkbox", { name: "Select all" }).click();
    await asked;
    await expect(ledger).not.toContainText("Paged row 004");
    await bar(1).getByRole("button", { name: "Merge with…" }).click();

    const pick = page.getByRole("dialog", { name: "Merge with…" });
    await expect(pick.getByRole("radio")).toHaveCount(6);
    await pick.getByRole("radio").filter({ hasText: "Paged row 005" }).click();
    await pick.getByRole("button", { name: "Compare" }).click();
    const merge = page.getByRole("dialog", { name: "Merge 2 rows" });
    await merge.getByRole("button", { name: "Merge", exact: true }).click();
    await expect(page.getByText(/^Rows merged: /)).toBeVisible();
    release();
    await page.unroute(search);

    const left = await page.evaluate(
      async ([wallet, account]) => {
        const r = await fetch(
          `/api/v1/wallets/${wallet}/transactions/register?accountId=${account}`,
        );
        return ((await r.json()).rows as { memo: string }[]).map((x) => x.memo);
      },
      [ids.wallet, ids.account] as const,
    );
    expect(left).toHaveLength(ROWS - 1);
    expect(
      left.filter((m) => m === "Paged row 004" || m === "Paged row 005"),
    ).toHaveLength(1);
  });

  await test.step("Merge with… finds an old row by its note, and lands on the row kept", async () => {
    // Without the search the last step left behind.
    await page.evaluate(
      (w) => localStorage.removeItem(`cb.reg.filters.${w}`),
      ids.wallet,
    );
    await page.goto(`/transactions?account=${ids.account}`);
    await ledger.getByText("Paged row 450").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Merge with…" }).click();
    const pick = page.getByRole("dialog", { name: "Merge with…" });
    // Row 020 is far past the newest rows the list starts with.
    const asked = page.waitForRequest(
      (r) =>
        register(0)(new URL(r.url())) &&
        new URL(r.url()).searchParams.get("q") === "Paged row 020",
    );
    await pick.getByLabel("Another row of this account").fill("Paged row 020");
    await asked;
    await page.getByRole("option", { name: /Paged row 020/ }).click();
    await pick.getByRole("button", { name: "Compare" }).click();
    const merge = page.getByRole("dialog", { name: "Merge 2 rows" });
    const landed = page.waitForRequest((r) => position(new URL(r.url())));
    await merge.getByRole("button", { name: "Merge", exact: true }).click();
    await expect(page.getByText(/^Rows merged: /).first()).toBeVisible();
    // The row kept is row 020's, the older, now with row 450's note; its
    // page, near the end, was not loaded.
    await landed;
    await expect(ledger.locator(".cb-row-landed")).toContainText(
      "Paged row 450",
    );
  });

  await test.step("Merge with… finds a row by its amount or its day", async () => {
    // Two rows older than the rest, each alone at its amount or its day: the
    // newest 100 rows do not hold them, and no note says what to type.
    await page.evaluate(
      async ([h, wallet, account]) => {
        const add = (date: string, amount: number, memo: string) =>
          fetch(`/api/v1/wallets/${wallet}/transactions`, {
            method: "POST",
            headers: h,
            body: JSON.stringify({ accountId: account, date, amount, memo }),
          });
        await add("2023-05-17", -12345, "Paged odd amount");
        await add("2023-06-21", -100, "Paged odd day");
      },
      [H, ids.wallet, ids.account] as const,
    );
    await page.goto(`/transactions?account=${ids.account}`);
    await ledger.getByText("Paged row 449").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Merge with…" }).click();
    const pick = page.getByRole("dialog", { name: "Merge with…" });
    const other = pick.getByLabel("Another row of this account");
    // The amount, typed unsigned, finds the row at -123.45.
    await other.fill("123.45");
    await expect(
      page.getByRole("option", { name: /Paged odd amount/ }),
    ).toBeVisible();
    await expect(page.getByRole("option")).toHaveCount(1);
    // The day, in the user's date format (ISO by default).
    await other.fill("2023-06-21");
    await expect(
      page.getByRole("option", { name: /Paged odd day/ }),
    ).toBeVisible();
    await expect(page.getByRole("option")).toHaveCount(1);
  });
});
