import { type Page, expect, test } from "@playwright/test";

// The KPI strip (#813): Scheduled, Budget, Goals and Reports open on the same
// card of equal cells, to mockup D2 of #810. Every figure says how much, with
// no minus sign (#805). On a card under 720 px wide (a tablet beside the
// sidebar, a phone) the cells go two to a row and an odd last one takes the
// whole row, so no figure breaks in two. On a wallet of its own, seeded here.
// Named "zrm-" so it runs after the main journey, whose admin it reuses; it
// also sets itself up when run alone.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

const pad = (n: number) => String(n).padStart(2, "0");
const now = new Date();
const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

async function seed(page: Page) {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const wallet = await page.evaluate(
    async ({ h, today }) => {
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
      await call("PATCH", "/api/v1/auth/me", {
        preferences: {
          ...(me.preferences ?? {}),
          tutorialSeen: true,
          tourOffers: false,
        },
      });
      const w = await call("POST", "/api/v1/wallets", {
        title: `KPI ${Date.now()}`,
        baseCurrency: "EUR",
      });
      const base = `/api/v1/wallets/${w.id}`;
      const acc = await call("POST", `${base}/accounts`, {
        name: "Current",
        type: "bank",
        initialBalance: 500000,
      });
      const food = await call("POST", `${base}/categories`, { name: "Food" });
      await call("PUT", `${base}/budgets/${food.id}`, {
        mode: "same",
        same: -30000,
      });
      await call("POST", `${base}/transactions`, {
        accountId: acc.id,
        date: today,
        amount: -12000,
        categoryId: food.id,
      });
      const goal = await call("POST", `${base}/goals`, {
        name: "Trip",
        targetAmount: 100000,
        note: "",
      });
      await call("POST", `${base}/goals/${goal.id}/contributions`, {
        date: today,
        amount: 25000,
        note: "",
      });
      const payee = await call("POST", `${base}/payees`, { name: "Energy" });
      const tpl = await call("POST", `${base}/templates`, {
        name: "Energy",
        accountId: acc.id,
        amount: -7800,
        payeeId: payee.id,
      });
      await call("POST", `${base}/schedules`, {
        templateId: tpl.id,
        unit: "month",
        everyN: 1,
        nextDue: today,
        autoPost: false,
      });
      return w.id as number;
    },
    { h: H, today },
  );
  await page.evaluate(
    (id) => localStorage.setItem("cb.currentWalletId", String(id)),
    wallet,
  );
}

/** The strip's cells as drawn: sizes, rules and the figures' text. */
const measure = (page: Page) =>
  page.getByTestId("kpi-strip").evaluate((strip) => {
    const px = (v: string) => Math.round(parseFloat(v));
    const cells = Array.from(
      strip.firstElementChild!.children,
    ) as HTMLElement[];
    const box = strip.getBoundingClientRect();
    return {
      radius: px(getComputedStyle(strip).borderTopLeftRadius),
      width: Math.round(box.width),
      cells: cells.map((c) => {
        const cs = getComputedStyle(c);
        const [label, value] = Array.from(c.children).map((e) =>
          getComputedStyle(e),
        );
        return {
          width: Math.round(c.getBoundingClientRect().width),
          top: Math.round(c.getBoundingClientRect().top),
          padding: `${px(cs.paddingTop)} ${px(cs.paddingLeft)}`,
          ruleLeft: px(cs.borderLeftWidth),
          label: `${px(label.fontSize)}/${label.fontWeight}`,
          value: `${px(value.fontSize)}/${value.fontWeight}`,
          mono: /mono/i.test(value.fontFamily),
          text: (c.children[1] as HTMLElement).innerText,
        };
      }),
    };
  });

const pages = ["/schedules", "/budget", "/goals", "/reports"];

test("one strip on Scheduled, Budget, Goals and Reports", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seed(page);

  for (const path of pages) {
    await test.step(path, async () => {
      await page.goto(path);
      await expect(page.getByTestId("kpi-strip")).toHaveCount(1);
      const m = await measure(page);
      expect(m.radius).toBe(10);
      expect(m.cells.length).toBeGreaterThan(1);
      // Equal cells on one line, split by 1 px rules.
      const widths = m.cells.map((c) => c.width);
      expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
      expect(new Set(m.cells.map((c) => c.top)).size).toBe(1);
      m.cells.forEach((c, i) => {
        expect(c.padding).toBe("16 20");
        expect(c.ruleLeft).toBe(i === 0 ? 0 : 1);
        expect(c.label).toBe("12/500");
        // The first figure leads; the rest sit beside it, smaller.
        expect(c.value).toBe(i === 0 ? "28/600" : "22/500");
        expect(c.mono).toBe(true);
        expect(c.text).not.toMatch(/[-−]\d/);
      });
    });
  }
});

test("on a tablet, two to a row, no figure in two", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await seed(page);
  await page.goto("/budget");
  const m = await measure(page);
  expect(m.cells).toHaveLength(3);
  expect(m.cells[0].top).toBe(m.cells[1].top);
  expect(m.cells[2].top).toBeGreaterThan(m.cells[0].top);
  expect(m.cells[2].width).toBeGreaterThan(m.width - 4);
  // The seeded figures are short: each cell is given a balance as long as a
  // real one ("14.560,18 €") before the lines are counted.
  const lines = await page
    .getByTestId("kpi-strip")
    .locator("dd:first-of-type")
    .evaluateAll((dds) =>
      dds
        .map((d) => {
          d.textContent = "14.560,18 €";
          return d;
        })
        .map((d) =>
          Math.round(
            d.getBoundingClientRect().height /
              parseFloat(getComputedStyle(d).lineHeight),
          ),
        ),
    );
  expect(lines.every((n) => n === 1)).toBe(true);
  expect(m.cells[0].padding).toBe("12 16");
  expect(m.cells[0].value).toBe("22/600");
  expect(m.cells[1].value).toBe("18/500");
});

test("on a phone, the lead across the first row and the others paired", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page);
  await page.goto("/goals");
  await expect(page.getByTestId("goals-free")).not.toHaveText("—");
  const m = await measure(page);
  expect(m.cells).toHaveLength(3);
  // The phone's rule (#922, #924): the lead figure across the whole first
  // row at 28px, the other two side by side at 22px.
  expect(m.cells[0].width).toBeGreaterThan(m.width - 4);
  expect(m.cells[1].top).toBeGreaterThan(m.cells[0].top);
  expect(m.cells[1].top).toBe(m.cells[2].top);
  expect(m.cells[0].padding).toBe("10 12");
  expect(m.cells[0].value).toBe("28/600");
  expect(m.cells[1].value).toBe("22/500");
});
