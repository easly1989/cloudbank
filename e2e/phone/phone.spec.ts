import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { expect, test } from "@playwright/test";

// The server as the Android app starts it, with the variables it gets there.
const secret = randomBytes(32).toString("base64url");
let dir = "";
let server: ChildProcess;
let url = "";

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "cloudbank-phone-"));
  server = spawn(process.env.E2E_PHONE_BINARY!, {
    env: {
      CB_ADDR: "127.0.0.1:0",
      CB_DATA_DIR: dir,
      CB_APP_SECRET: secret,
      CB_SECRET_KEY: randomBytes(32).toString("base64url"),
      TMPDIR: dir,
      TZ: "Europe/Rome",
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const line = await new Promise<string>((resolve, reject) => {
    createInterface({ input: server.stdout! }).once("line", resolve);
    server.once("error", reject);
    server.once("exit", (code) => reject(new Error(`exit ${code}`)));
  });
  expect(line).toMatch(/^CLOUDBANK_READY http:\/\/127\.0\.0\.1:\d+$/);
  url = line.split(" ")[1];
});

// Closing its stdin is how the app stops it.
test.afterAll(async () => {
  const code = new Promise((resolve) => server.once("exit", resolve));
  server.stdin!.end();
  expect(await code).toBe(0);
  rmSync(dir, { recursive: true, force: true });
});

test("nobody gets in without the app's cookie", async ({ page }) => {
  for (const path of [
    "/",
    "/healthz",
    "/manifest.webmanifest",
    "/api/v1/bootstrap",
  ]) {
    const answer = await page.goto(url + path);
    expect(answer!.status(), path).toBe(403);
    expect((await answer!.json()).error.code).toBe("app_only");
  }
});

test("with it the person is in, and adds a transaction", async ({ page }) => {
  await page.context().addCookies([
    {
      name: "cb_app",
      value: secret,
      url,
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
  await page.goto(url);
  await expect(page.getByRole("radio", { name: "Phone" })).toBeChecked();
  await expect(page.getByRole("radio", { name: "Server" })).toBeDisabled();
  await page.getByRole("button", { name: "Continue" }).click();

  // An empty wallet to make, as on a new server.
  await page.getByLabel("Wallet name").fill("Mine");
  await page.getByRole("button", { name: "Create wallet" }).click();
  await expect(page).toHaveURL(`${url}/`);

  const accountId = await page.evaluate(async () => {
    const send = async (method: string, path: string, body?: object) => {
      const res = await fetch(`/api/v1${path}`, {
        method,
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "XMLHttpRequest",
        },
        body: body && JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`${path}: ${res.status}`);
      return res.json();
    };
    await send("PATCH", "/auth/me", {
      preferences: { tutorialSeen: true, tourOffers: false },
    });
    const [wallet] = await send("GET", "/wallets");
    const account = await send("POST", `/wallets/${wallet.id}/accounts`, {
      name: "Cash",
      type: "cash",
    });
    return account.id as number;
  });

  await page.goto(`${url}/transactions?account=${accountId}`);
  await page.getByRole("button", { name: "Add transaction" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Amount", { exact: true }).fill("12.50");
  await sheet.getByRole("button", { name: /^More details/ }).click();
  await sheet.getByLabel("Memo", { exact: true }).fill("Bread");
  await sheet.getByLabel("Memo", { exact: true }).press("Enter");
  await expect(sheet).toBeHidden();
  await expect(page.getByText("Bread").first()).toBeVisible();

  // Signed in by the app, not by a session of the page's own.
  expect((await page.context().cookies()).map((c) => c.name)).toEqual([
    "cb_app",
  ]);
  const workers = await page.evaluate(
    async () => (await navigator.serviceWorker.getRegistrations()).length,
  );
  expect(workers).toBe(0);

  // What the phone has not is not reached by its address, nor found.
  for (const path of [
    "account/tokens",
    "connections/mail",
    "notifications/push",
    "notifications/timing",
    "admin",
    "admin/people",
  ]) {
    await page.goto(`${url}/settings/${path}`);
    await expect(page, path).toHaveURL(`${url}/settings/home`);
  }
  await page
    .getByRole("searchbox", { name: "Find a setting" })
    .fill("password");
  await expect(page.getByText(/No setting matches/)).toBeVisible();

  await page.goto(`${url}/settings/connections/bank-sync`);
  await expect(
    page.getByRole("heading", { name: "Connecting banks needs a server" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Import", exact: true }).click();
  await expect(page).toHaveURL(`${url}/settings/wallet/import`);

  // What the app is, where the accounts are, and nothing that is not built yet.
  await page.goto(`${url}/settings/home`);
  await page
    .getByRole("searchbox", { name: "Find a setting" })
    .fill("where accounts");
  await page.getByRole("link", { name: /Where the accounts are/ }).click();
  await expect(page).toHaveURL(`${url}/settings/app#accounts-place`);
  await expect(page.locator("#accounts-place")).toHaveText(
    "On this phone1 wallet",
  );
  await expect(page.locator("#app-source a")).toHaveAttribute(
    "href",
    "https://github.com/easly1989/cloudbank",
  );

  // On a phone's screen the version is in the About list, with no tile above it.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${url}/settings/home`);
  const about = page.locator("#about");
  await expect(about.getByText("CloudBank", { exact: true })).toBeVisible();
  await expect(page.locator('a[href="/settings/home#about"]')).toHaveCount(0);
});
