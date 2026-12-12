import { type Browser, type Page, expect, test } from "@playwright/test";

// Settings, sign-in and the first wallet on a phone (#926, the #824 mockup):
// each settings group is a screen of its own whose name in the top bar opens
// the others, Find is Find a setting, the middle button is empty except
// Connect a bank and Add user, every press target is 44px and nothing scrolls
// sideways at 390 or 320px. The screens before the app have no bottom bar and
// fit 320px. Named "zvg-" so it runs after the main journey, whose admin it
// reuses; it also sets itself up.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});

async function signIn(page: Page) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.evaluate(async (H) => {
    const call = async (method: string, url: string, body?: unknown) => {
      const r = await fetch(url, {
        method,
        headers: H,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!r.ok)
        throw new Error(`${method} ${url}: ${r.status} ${await r.text()}`);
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
      title: `Phone settings ${Date.now()}`,
      baseCurrency: "EUR",
    });
    localStorage.setItem("cb.currentWalletId", String(w.id));
  }, H);
}

/** The top bar's section picker: the section, then how many there are. */
const picked = (name: string) =>
  new RegExp(`^${name}\\s*Settings · 8 sections$`);

const bar = (page: Page) =>
  page.getByRole("navigation", { name: "Page actions" });
const disc = (page: Page) => page.locator("[data-phone-bar] [class*=disc]");

/** How far the page, or anything in it, scrolls sideways. */
const sideways = (page: Page) =>
  page.evaluate(() => {
    const doc =
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth;
    const inner = Array.from(
      document.querySelectorAll<HTMLElement>("body *"),
    ).filter((el) => {
      const x = getComputedStyle(el).overflowX;
      return (
        (x === "auto" || x === "scroll") && el.scrollWidth > el.clientWidth + 1
      );
    });
    return { doc, inner: inner.map((el) => el.className || el.tagName) };
  });

async function noSideways(page: Page, widths = [390, 320]) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 844 });
    await expect
      .poll(() => sideways(page), { message: `at ${width}px` })
      .toEqual({ doc: 0, inner: [] });
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

/**
 * Every press target on the screen under 44px: links and buttons, fields,
 * switches (pressed on their track and the strip around it), chips and
 * checkboxes. Links inside running text are exempt, as WCAG has them.
 */
const small = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    const sel = [
      "a[href]",
      "button",
      "input:not([type=hidden])",
      "textarea",
      "label.mantine-Switch-track",
      "label.mantine-Chip-label",
      ".mantine-Checkbox-body",
    ].join(",");
    for (const el of document.querySelectorAll<HTMLElement>(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (getComputedStyle(el).visibility === "hidden") continue;
      // A switch's or a checkbox's own input sits under what is pressed; a
      // field's input sits in its 44px box. A number field's arrows are
      // hidden from everyone but a mouse, the field itself is the target.
      if (el.matches(".mantine-Switch-input, .mantine-Checkbox-input"))
        continue;
      if (el.closest("[aria-hidden=true]")) continue;
      if (el.matches("input")) {
        const box = el
          .closest(".mantine-Input-wrapper")
          ?.getBoundingClientRect();
        if (box && box.height >= 43.5) continue;
      }
      if (el.closest("[data-shown=no]")) continue;
      if (el.matches("a") && getComputedStyle(el).display === "inline")
        continue;
      let h = r.height;
      if (el.matches(".mantine-Switch-track")) {
        const after = getComputedStyle(el, "::after");
        if (after.content !== "none") h -= 2 * parseFloat(after.top);
      }
      if (h < 43.5) {
        const name = (
          el.getAttribute("aria-label") ||
          el.textContent ||
          el.tagName
        ).trim();
        out.push(`${name.slice(0, 40)}: ${Math.round(h)}px`);
      }
    }
    return out;
  });

const GROUPS: [string, string, string | null][] = [
  ["home", "Home", null],
  ["account", "Account", null],
  ["personalization", "Personalization", null],
  ["wallet", "Wallet", null],
  ["connections", "Connections", "Connect a bank"],
  ["notifications", "Notifications", null],
  ["ai", "AI", null],
  ["admin", "Administration", "Add user"],
];

test("every settings group is a screen of its own, usable at 390 and 320px", async ({
  page,
}) => {
  test.slow();
  await signIn(page);
  for (const [id, name, main] of GROUPS) {
    await test.step(name, async () => {
      await page.goto(`/settings/${id}`);
      await page.waitForLoadState("networkidle");
      // The section is the top bar's title, and says how many there are.
      const picker = page.getByRole("button", { name: picked(name) });
      await expect(picker).toBeVisible();
      await expect(picker).toContainText(`${name}Settings · 8 sections`);
      // The desktop's nav is not on a phone: the bar has the way back.
      await expect(
        page.getByRole("link", { name: "Back to CloudBank" }),
      ).toHaveCount(0);
      await expect(
        bar(page).getByRole("button", { name: "Find a setting" }),
      ).toBeVisible();
      if (main) {
        await expect(
          bar(page).getByRole("button", { name: main }),
        ).toBeVisible();
        await expect(disc(page)).toHaveCount(1);
      } else {
        await expect(disc(page)).toHaveCount(0);
      }
      expect(await small(page), `${name}: targets under 44px`).toEqual([]);
      await noSideways(page);
    });
  }
});

test("the section's name in the top bar opens the others", async ({ page }) => {
  await signIn(page);
  await page.goto("/settings/account");
  await page.getByRole("button", { name: picked("Account") }).tap();
  const sheet = page.getByRole("dialog", { name: "Settings" });
  for (const [, name] of GROUPS) {
    await expect(
      sheet.getByRole("button", { name, exact: true }),
    ).toBeVisible();
  }
  await expect(sheet.getByRole("button", { name: "Account" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await sheet.getByRole("button", { name: "Wallet" }).tap();
  await expect(page).toHaveURL(/\/settings\/wallet$/);
  await expect(sheet).toBeHidden();
  await expect(
    page.getByRole("button", { name: picked("Wallet") }),
  ).toBeVisible();

  // A sub-page has its name and a way back to its section instead.
  await page.goto("/settings/connections/bank-sync");
  await expect(
    page.getByRole("heading", { level: 1, name: "Bank sync" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Back to Connections" }).tap();
  await expect(page).toHaveURL(/\/settings\/connections$/);
});

test("Find is Find a setting, and More keeps the way back", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/settings/home");
  const field = page.getByRole("searchbox", { name: "Find a setting" });
  // Out of sight until the bar's Find asks for it.
  await expect(page.locator("[data-shown=no]")).toHaveCount(1);
  await bar(page).getByRole("button", { name: "Find a setting" }).tap();
  await expect(field).toBeFocused();
  await expect(page.locator("[data-shown=no]")).toHaveCount(0);
  expect((await field.boundingBox())!.width).toBeGreaterThan(300);
  await field.fill("theme");
  await page.getByRole("link", { name: /^Theme/ }).tap();
  await expect(page).toHaveURL(/\/settings\/personalization#theme$/);
  await expect(
    page.getByRole("button", { name: picked("Personalization") }),
  ).toBeVisible();

  await bar(page).getByRole("button", { name: "More", exact: true }).tap();
  const more = page.getByRole("dialog", { name: "More" });
  await more.getByRole("link", { name: "Back to CloudBank" }).tap();
  await expect(page).toHaveURL(/\/$/);
});

test("the two middle buttons: Connect a bank and Add user", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/settings/connections");
  await bar(page).getByRole("button", { name: "Connect a bank" }).tap();
  await expect(page).toHaveURL(/\/settings\/connections\/bank-sync$/);
  const connect = page.getByRole("dialog", { name: "Connect a bank" });
  await expect(connect).toBeVisible();
  await connect.getByRole("button", { name: "Close" }).tap();
  // On Bank sync itself the middle is the same button.
  await bar(page).getByRole("button", { name: "Connect a bank" }).tap();
  await expect(connect).toBeVisible();
  await connect.getByRole("button", { name: "Close" }).tap();

  await page.goto("/settings/admin");
  await bar(page).getByRole("button", { name: "Add user" }).tap();
  await expect(page).toHaveURL(/\/settings\/admin\/people$/);
  const create = page.getByRole("dialog", { name: "Create a user" });
  await expect(create).toBeVisible();
  await create.getByRole("button", { name: "Close" }).tap();
  // People are cards, not a table that scrolls sideways.
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(page.locator("main")).toContainText("Admin · Active");
  expect(await small(page)).toEqual([]);
  await noSideways(page);
});

/** A context with no one signed in, at 320px. */
async function signedOut(browser: Browser) {
  const ctx = await browser.newContext({
    viewport: { width: 320, height: 700 },
    isMobile: true,
    hasTouch: true,
  });
  return { ctx, page: await ctx.newPage() };
}

/** Everything on the screen within its 320px. */
const inside = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("main *"))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return (
          r.width > 0 && (r.left < -0.5 || r.right > window.innerWidth + 0.5)
        );
      })
      .map((el) => el.className || el.tagName),
  );

test("sign-in has no bottom bar and fits 320px", async ({ browser }) => {
  const { ctx, page } = await signedOut(browser);
  await page.goto("/login");
  await expect(
    page.getByRole("heading", { level: 1, name: "Sign in to CloudBank" }),
  ).toBeVisible();
  await expect(page.locator("[data-phone-bar]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Links" })).toBeVisible();
  expect(await inside(page)).toEqual([]);
  await expect.poll(() => sideways(page)).toEqual({ doc: 0, inner: [] });
  expect(await small(page)).toEqual([]);
  await ctx.close();
});

test("the first wallet has no bottom bar and fits 320px", async ({
  page,
  browser,
}) => {
  // A new person has no wallet yet: their first screen is the first wallet.
  await signIn(page);
  const username = `phone${Date.now()}`;
  await page.evaluate(
    async ({ H, username }) => {
      const r = await fetch("/api/v1/admin/users", {
        method: "POST",
        headers: H,
        body: JSON.stringify({
          username,
          password: "supersecret1",
          isAdmin: false,
        }),
      });
      if (!r.ok) throw new Error(`create user: ${r.status}`);
    },
    { H, username },
  );
  const { ctx, page: phone } = await signedOut(browser);
  await phone.goto("/login");
  await phone.getByLabel("Username").fill(username);
  await phone.locator('input[type="password"]').fill("supersecret1");
  await phone.getByRole("button", { name: "Sign in" }).tap();
  await expect(
    phone.getByRole("heading", { level: 1, name: "Create your first wallet" }),
  ).toBeVisible();
  await expect(phone.locator("[data-phone-bar]")).toHaveCount(0);
  await expect(
    phone.getByRole("button", { name: "Create wallet" }),
  ).toBeVisible();
  expect(await inside(phone)).toEqual([]);
  await expect.poll(() => sideways(phone)).toEqual({ doc: 0, inner: [] });
  expect(await small(phone)).toEqual([]);
  await ctx.close();
});
