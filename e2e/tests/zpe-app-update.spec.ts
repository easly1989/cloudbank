import http from "node:http";
import type { AddressInfo } from "node:net";

import { type Page, expect, test } from "@playwright/test";

// A new build reaches a page left open on the old one (#578). The server says
// 404 for a chunk it no longer has, instead of serving the app shell as code;
// the page reloads once onto the new build when that happens; and a new build
// is offered in a notice, never swapped in under the open page.
// Named "zpe-" so it runs after the main journey, whose admin it reuses; it
// also sets itself up when run alone.

const H = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

test.use({ viewport: { width: 1440, height: 1000 } });

async function signIn(page: Page, origin = "") {
  await page.goto(`${origin}/`);
  await page.waitForLoadState("networkidle");
  await page.evaluate(async (h) => {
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
      preferences: { ...me.preferences, tutorialSeen: true, tourOffers: false },
    });
    const wallets = await call("GET", "/api/v1/wallets");
    if (!wallets.length)
      await call("POST", "/api/v1/wallets", {
        title: "Update",
        baseCurrency: "EUR",
      });
  }, H);
  await page.goto(`${origin}/`);
  await page.waitForLoadState("networkidle");
}

test("a missing file is a 404 and the shell is always asked again", async ({
  request,
}) => {
  const shell = await request.get("/");
  expect(shell.headers()["cache-control"]).toBe("no-cache");
  const route = await request.get("/transactions");
  expect(route.status()).toBe(200);
  expect(route.headers()["content-type"]).toContain("text/html");

  const html = await shell.text();
  const script = html.match(/\/assets\/index-[\w-]+\.js/)?.[0];
  expect(script).toBeTruthy();
  const asset = await request.get(script!);
  expect(asset.headers()["cache-control"]).toContain("immutable");

  const gone = await request.get("/assets/VehiclesPage-oldbuild.js");
  expect(gone.status()).toBe(404);
  expect(gone.headers()["content-type"] ?? "").not.toContain("text/html");
});

test.describe("without a service worker", () => {
  test.use({ serviceWorkers: "block" });

  test("a page whose code is gone reloads once onto the new build", async ({
    page,
  }) => {
    await signIn(page);
    let loads = 0;
    page.on("load", () => loads++);
    // The open page is the old build: its Vehicles chunk is gone until the
    // page reloads onto the new one. Failing only the first request is not
    // enough, since Chromium fetches a failed module again on import.
    let reloaded = false;
    page.on("request", (r) => {
      if (r.isNavigationRequest() && r.frame() === page.mainFrame())
        reloaded = true;
    });
    await page.route(/\/assets\/VehiclesPage-[\w-]+\.js$/, (route) =>
      reloaded
        ? route.continue()
        : route.fulfill({ status: 404, body: "404 page not found" }),
    );
    await page.getByRole("link", { name: "Vehicles" }).first().click();
    await expect(page.getByRole("heading", { name: "Vehicles" })).toBeVisible();
    expect(loads).toBe(1);
    await expect(page.getByText("This page stopped working")).toHaveCount(0);
  });

  test("a chunk that keeps failing shows the error, not a reload loop", async ({
    page,
  }) => {
    await signIn(page);
    let loads = 0;
    page.on("load", () => loads++);
    await page.route(/\/assets\/VehiclesPage-[\w-]+\.js$/, (route) =>
      route.fulfill({ status: 404, body: "404 page not found" }),
    );
    await page.getByRole("link", { name: "Vehicles" }).first().click();
    await expect(page.getByText("This page stopped working")).toBeVisible();
    await page.waitForTimeout(1500);
    expect(loads).toBe(1);
  });
});

/**
 * The app behind a proxy that can start serving a "new build": the same app
 * with a service worker one byte longer. Playwright cannot route the browser's
 * own update check of a worker script, so the server side has to change.
 */
async function startProxy(target: string) {
  let nextBuild = "";
  // Only ever the app under test: the host is fixed, the request gives the path.
  const app = new URL(target);
  const server = http.createServer((req, res) => {
    const path =
      req.url?.startsWith("/") && !req.url.startsWith("//") ? req.url : "/";
    const headers = { ...req.headers, "accept-encoding": "identity" };
    const upstream = http.request(
      {
        protocol: app.protocol,
        hostname: app.hostname,
        port: app.port,
        path,
        method: req.method,
        headers,
      },
      (up) => {
        if (!(nextBuild && path === "/sw.js")) {
          res.writeHead(up.statusCode ?? 502, up.headers);
          up.pipe(res);
          return;
        }
        const chunks: Buffer[] = [];
        up.on("data", (c: Buffer) => chunks.push(c));
        up.on("end", () => {
          const body = Buffer.concat([...chunks, Buffer.from(nextBuild)]);
          res.writeHead(up.statusCode ?? 200, {
            ...up.headers,
            "content-length": String(body.length),
          });
          res.end(body);
        });
      },
    );
    req.pipe(upstream);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    release: () => {
      nextBuild = "\n// next build\n";
    },
    /** A next build whose download breaks off, a different one each time. */
    releaseBroken: (n: number) => {
      nextBuild = `\n// ${n}\nself.addEventListener("install", (e) => e.waitUntil(Promise.reject(new Error("cut off"))));\n`;
    },
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

// The notice sits at the bottom of the screen, where the register's selection
// bar is: while rows are picked it steps aside, and comes back once the
// selection is cleared, on a desktop and on a phone (#784).
for (const phone of [false, true]) {
  test.describe(phone ? "on a phone" : "on a desktop", () => {
    if (phone)
      test.use({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      });

    test("the notice steps aside while rows are picked", async ({
      page,
      baseURL,
    }) => {
      const proxy = await startProxy(baseURL ?? "http://localhost:8080");
      try {
        await signIn(page, proxy.origin);
        // Enough rows that the phone's bar sticks to the bottom of the screen.
        const account = await page.evaluate(async (h) => {
          const call = async (url: string, body: unknown) =>
            (
              await fetch(url, {
                method: "POST",
                headers: h,
                body: JSON.stringify(body),
              })
            ).json();
          const wallet = (await (await fetch("/api/v1/wallets")).json())[0];
          localStorage.setItem("cb.currentWalletId", String(wallet.id));
          const base = `/api/v1/wallets/${wallet.id}`;
          const acc = await call(`${base}/accounts`, {
            name: `Update room ${Date.now()}`,
            type: "bank",
          });
          for (let d = 1; d <= 12; d++)
            await call(`${base}/transactions`, {
              accountId: acc.id,
              date: `2026-02-${String(d).padStart(2, "0")}`,
              amount: -100 * d,
              memo: `Row ${d}`,
            });
          return acc.id as number;
        }, H);
        await page.goto(`${proxy.origin}/transactions?account=${account}`);
        await page.evaluate(() => navigator.serviceWorker.ready);
        await page.reload();
        await page.waitForLoadState("networkidle");

        proxy.release();
        await page.evaluate(() =>
          document.dispatchEvent(new Event("visibilitychange")),
        );
        const notice = page.getByRole("status", { name: /new version/i });
        await expect(notice).toBeVisible();

        const clear = page.getByRole("button", { name: "Clear", exact: true });
        if (phone) {
          const bar = page.getByRole("navigation", { name: "Page actions" });
          const more = page.getByRole("dialog", { name: "More" });
          // The reconcile panel takes the bar's place: the notice waits too.
          await bar.getByRole("button", { name: "More" }).click();
          await more.getByRole("button", { name: "Reconcile" }).click();
          await expect(more).toBeHidden();
          await expect(notice).toBeHidden();
          await page
            .getByRole("button", { name: "Cancel", exact: true })
            .click();
          await expect(notice).toBeVisible();
          // Select rows shows the bar before any row is picked.
          await bar.getByRole("button", { name: "More" }).click();
          await more.getByRole("button", { name: "Select rows" }).click();
          await expect(more).toBeHidden();
          await expect(notice).toBeHidden();
          await clear.click();
          await expect(notice).toBeVisible();
          await bar.getByRole("button", { name: "More" }).click();
          await more.getByRole("button", { name: "Select rows" }).click();
          await expect(more).toBeHidden();
          await page.locator("[data-row-id]").nth(0).click();
          await page.locator("[data-row-id]").nth(1).click();
        } else {
          await page.getByRole("checkbox", { name: /Row 12/ }).check();
          await page.getByRole("checkbox", { name: /Row 11/ }).check();
        }
        const count = page.getByText("2 selected");
        await expect(notice).toBeHidden();
        await expect(count).toBeInViewport();
        await expect(clear).toBeInViewport();

        await clear.click();
        await expect(count).toHaveCount(0);
        await expect(notice).toBeVisible();
      } finally {
        await page.close();
        await proxy.close();
      }
    });
  });
}

test("a new build is offered, and switched to only when chosen", async ({
  page,
  baseURL,
}) => {
  const proxy = await startProxy(baseURL ?? "http://localhost:8080");
  try {
    await signIn(page, proxy.origin);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForLoadState("networkidle");
    expect(
      await page.evaluate(() => !!navigator.serviceWorker.controller),
    ).toBe(true);

    const notice = page.getByRole("status", { name: /new version/i });
    const comeBack = () =>
      page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
    let loads = 0;
    page.on("load", () => loads++);

    // The server moves to a new build; coming back to the app asks again.
    proxy.release();
    await comeBack();
    await expect(notice).toBeVisible();

    // Later hides it until the next check; the page has not moved.
    await notice.getByRole("button", { name: "Later" }).click();
    await expect(notice).toBeHidden();
    await comeBack();
    await expect(notice).toBeVisible();
    expect(loads).toBe(0);

    // Update: the new worker takes over and the page reloads onto it.
    await notice.getByRole("button", { name: "Update" }).click();
    await expect.poll(() => loads).toBe(1);
    await page.waitForLoadState("networkidle");
    await expect(notice).toBeHidden();
    const waiting = await page.evaluate(
      async () => !!(await navigator.serviceWorker.getRegistration())?.waiting,
    );
    expect(waiting).toBe(false);
  } finally {
    await page.close();
    await proxy.close();
  }
});

// A phone drops the network or puts the app away while the new build downloads.
// The download that succeeds later must still be offered, without a restart
// (#972). And an app that is only just opening gets it without a second notice.
test("a build is offered after its download broke off, and an app that opens gets it", async ({
  page,
  context,
  baseURL,
}) => {
  const proxy = await startProxy(baseURL ?? "http://localhost:8080");
  try {
    await signIn(page, proxy.origin);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForLoadState("networkidle");
    const notice = page.getByRole("status", { name: /new version/i });
    const comeBack = () =>
      page.evaluate(async () => {
        const reg = (await navigator.serviceWorker.getRegistration())!;
        document.dispatchEvent(new Event("visibilitychange"));
        await reg.update().catch(() => {});
        while (reg.installing) await new Promise((r) => setTimeout(r, 50));
      });
    for (const n of [1, 2]) {
      proxy.releaseBroken(n);
      await comeBack();
      await expect(notice).toBeHidden();
    }
    proxy.release();
    await comeBack();
    await expect(notice).toBeVisible();

    // The app is opened beside this forgotten page, which keeps the new build
    // waiting. It switches by itself when the old worker is idle; the browser
    // may keep that one for a while, and then the app offers the build.
    const opened = await context.newPage();
    let loads = 0;
    opened.on("load", () => loads++);
    await opened.goto(`${proxy.origin}/transactions`);
    const offer = opened.getByRole("status", { name: /new version/i });
    await expect
      .poll(async () => loads === 2 || (await offer.isVisible()))
      .toBe(true);
    if (loads < 2) await offer.getByRole("button", { name: "Update" }).click();
    await expect.poll(() => loads, { timeout: 10_000 }).toBe(2);
    await opened.waitForLoadState("networkidle");
    await expect(opened).toHaveURL(/\/transactions$/);
    // It runs the new build now: no notice, and none a moment later either.
    await opened.waitForTimeout(1000);
    await expect(offer).toBeHidden();
    expect(loads).toBe(2);
    // The page left open keeps what is on screen, and the notice.
    await expect(notice).toBeVisible();
  } finally {
    await context.close();
    await proxy.close();
  }
});
