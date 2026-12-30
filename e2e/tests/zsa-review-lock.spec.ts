import { expect, test, type Page } from "@playwright/test";

// A possible duplicate waits from a choice on it until it has left (#1044): it
// leaves when the server has said yes, without waiting for the review to load.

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
    await api(page, "POST", "/wallets", { title: "Lock", baseCurrency: "EUR" });
    wallets = (await api(page, "GET", "/wallets")).json;
  }
  await page.evaluate(
    (id) => localStorage.setItem("cb.currentWalletId", String(id)),
    wallets[0].id,
  );
  return `/wallets/${wallets[0].id}`;
}

/** Holds the requests to a path until it is let go. */
async function hold(page: Page, url: RegExp) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route(url, async (route) => {
    await gate;
    await route.continue();
  });
  return release;
}

test("a pair waits for its choice, then leaves before the review has loaded", async ({
  page,
}) => {
  const w = await signIn(page);
  const acc = (
    await api(page, "POST", `${w}/accounts`, {
      name: `Lock ${Date.now()}`,
      type: "bank",
    })
  ).json.id as number;
  // Three pairs, by their amounts.
  for (const amount of [-1111, -2222, -3333])
    for (const date of ["2026-03-02", "2026-03-04"])
      await api(page, "POST", `${w}/transactions`, {
        accountId: acc,
        date,
        amount,
        memo: "invented",
      });
  await page.goto(`/review?account=${acc}`);
  const cards = page.locator('[id^="pair-"]');
  await expect(cards).toHaveCount(3);
  const ids = await cards.evaluateAll((all) => all.map((c) => c.id));
  const [first, second, third] = ids.map((id) => page.locator(`[id="${id}"]`));
  const not = (card: typeof first) =>
    card.getByRole("button", { name: "Not a duplicate" });

  const save = await hold(page, /\/duplicates|\/dismiss/);
  const load = await hold(page, /\/transactions\/review$/);
  await not(first).focus();
  await page.keyboard.press("Enter");
  await expect(first).toHaveAttribute("aria-busy", "true");
  await expect(first.getByText("Please wait…")).toBeVisible();
  for (const b of await first.getByRole("button").all())
    await expect(b).toBeDisabled();
  await expect(not(second)).toBeEnabled();
  await expect(page.locator("button[data-loading]")).toHaveCount(1);
  if (process.env.LOCK_SHOT)
    await page.screenshot({ path: process.env.LOCK_SHOT });

  save();
  await expect(page.getByText("Marked as not a duplicate")).toBeVisible();
  await expect(first).toHaveCount(0);
  await expect(cards).toHaveCount(2);
  await expect(second).toBeFocused();
  load();

  // Refused: it works again, with the focus where it was.
  await page.route(/\/duplicates|\/dismiss/, (route) => route.abort());
  await not(second).focus();
  await page.keyboard.press("Enter");
  await expect(not(second)).toBeEnabled();
  await expect(not(second)).toBeFocused();
  await expect(cards).toHaveCount(2);
  await page.unroute(/\/duplicates|\/dismiss/);

  // A double click takes one pair, not the one that moves into its place. Clicks
  // in the half second after a pair has left are ignored, so this one waits.
  await page.waitForTimeout(600);
  await not(second).dblclick();
  await expect(second).toHaveCount(0);
  await expect(third).toBeVisible();
  await expect(not(third)).toBeEnabled();
  await page.reload();
  await expect(cards).toHaveCount(1);
  await expect(third).toBeVisible();
});

test("a pair still waits when Review is left and opened again, and loses one row", async ({
  page,
}) => {
  const w = await signIn(page);
  const acc = (
    await api(page, "POST", `${w}/accounts`, {
      name: `Leave ${Date.now()}`,
      type: "bank",
    })
  ).json.id as number;
  for (const amount of [-4444, -5555])
    for (const date of ["2026-03-02", "2026-03-04"])
      await api(page, "POST", `${w}/transactions`, {
        accountId: acc,
        date,
        amount,
        memo: "invented",
      });
  await page.goto(`/review?account=${acc}`);
  const cards = page.locator('[id^="pair-"]');
  await expect(cards).toHaveCount(2);
  const ids = await cards.evaluateAll((all) => all.map((c) => c.id));
  const [first, second] = ids.map((id) => page.locator(`[id="${id}"]`));

  // Both bins of a pair, before the first one's question: only one row goes.
  let deletes = 0;
  page.on("request", (r) => {
    if (r.method() === "DELETE") deletes++;
  });
  const count = await hold(page, /reconciled/);
  await first.evaluate((card) =>
    card
      .querySelectorAll<HTMLButtonElement>('button[aria-label="Delete"]')
      .forEach((b) => b.click()),
  );
  await expect(first).toHaveAttribute("aria-busy", "true");
  const gone = await hold(page, /\/transactions\/\d+(\?.*)?$/);
  count();
  const question = page.getByRole("dialog");
  await question.getByRole("button", { name: "Delete" }).click();
  await expect(question).toHaveCount(0);

  // Away and back in the app, before the server has answered.
  await page.evaluate(() => {
    history.pushState(null, "", "/accounts");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(cards).toHaveCount(0);
  await page.goBack();
  await expect(cards).toHaveCount(2);
  await expect(first).toHaveAttribute("aria-busy", "true");
  for (const b of await first.getByRole("button").all())
    await expect(b).toBeDisabled();
  await expect(
    second.getByRole("button", { name: "Not a duplicate" }),
  ).toBeEnabled();

  gone();
  await expect(first).toHaveCount(0);
  await expect(second).toBeVisible();
  expect(deletes).toBe(1);
});
