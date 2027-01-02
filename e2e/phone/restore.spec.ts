import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type APIRequestContext,
  expect,
  type Page,
  test,
} from "@playwright/test";

import { letIn, type PhoneServer, startPhone } from "./server";

const dirs: string[] = [];
const running: PhoneServer[] = [];
const phone = async (dir?: string, address?: string, key?: string) => {
  if (!dir) dirs.push((dir = mkdtempSync(join(tmpdir(), "cloudbank-phone-"))));
  const server = await startPhone(dir, address, key);
  running.push(server);
  return { ...server, dir };
};

test.afterEach(async () => {
  for (const server of running.splice(0)) await server.stop();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** The backup of a phone with a wallet, an account and two transactions, and maybe an AI. */
async function backup(request: APIRequestContext, ai?: object, key?: string) {
  const old = await phone(undefined, undefined, key);
  const send = async (method: string, path: string, data: object = {}) => {
    const answer = await request.fetch(`${old.url}/api/v1${path}`, {
      method,
      data,
      headers: {
        Cookie: `cb_app=${old.secret}`,
        "X-Requested-With": "XMLHttpRequest",
      },
    });
    expect(answer.ok(), path).toBe(true);
    return answer.status() === 204 ? {} : await answer.json();
  };
  await send("POST", "/app/start");
  await send("PATCH", "/auth/me", {
    locale: "it",
    preferences: { tutorialSeen: true, tourOffers: false },
  });
  const wallet = await send("POST", "/wallets", {
    title: "Casa",
    baseCurrency: "EUR",
  });
  const account = await send("POST", `/wallets/${wallet.id}/accounts`, {
    name: "Contanti",
    type: "cash",
  });
  for (const memo of ["Pane", "Latte"]) {
    await send("POST", `/wallets/${wallet.id}/transactions`, {
      accountId: account.id,
      date: "2026-01-15",
      amount: -1250,
      memo,
    });
  }
  if (ai) await send("PUT", "/ai/settings", ai);
  await send("POST", "/app/backup");
  const file = readFileSync(join(old.dir, "backup", "cloudbank.zip"));
  return { file, account };
}

async function choose(page: Page, button: string, buffer: Buffer) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: button }).click();
  await (
    await chooser
  ).setFiles({
    name: "CloudBank.zip",
    mimeType: "application/zip",
    buffer,
  });
}

// #1043: a phone's backup, and another phone that nobody has used.
test("a backup comes back on a new phone, and the page says so once", async ({
  page,
  request,
}) => {
  const { file, account } = await backup(request);
  const fresh = await phone();
  await letIn(page.context(), fresh);
  await page.goto(fresh.url);
  await choose(page, "I have a backup", file.subarray(0, file.length / 2));
  await expect(
    page.getByRole("heading", { name: "This file cannot be used" }),
  ).toBeVisible();
  await choose(page, "Choose another file", file);
  await expect(
    page.getByRole("heading", { name: "Is this the right backup?" }),
  ).toBeVisible();
  await expect(page.getByRole("definition").first()).toHaveText(
    "2 transactions",
  );
  // The phone's Back leaves the file, and the first page is as before.
  await page.goBack();
  await expect(page.getByRole("button", { name: "Continue" })).toBeEnabled();

  await choose(page, "I have a backup", file);
  await page.getByRole("button", { name: "Restore these accounts" }).click();
  await expect(
    page.getByRole("heading", { name: "Putting your accounts back…" }),
  ).toBeVisible();
  expect(await fresh.ended).toBe(0);
  const next = await phone(fresh.dir, new URL(fresh.url).host);
  await letIn(page.context(), next);

  // In the language of the person who is back.
  await expect(
    page.getByRole("heading", { name: "I tuoi conti sono tornati" }),
  ).toBeVisible();
  await expect(
    page.getByText("1 portafoglio e 2 movimenti, fino al 15 gennaio 2026."),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Apri CloudBank" }).click();
  await expect(page.getByText("Contanti").first()).toBeVisible();
  await page.goto(`${next.url}/transactions?account=${account.id}`);
  await expect(page.getByText("Latte").first()).toBeVisible();
});

// #1060: where the AI of a backup sends is not for the file to say.
test("the AI of a backup stays off until the person knows its address", async ({
  page,
  request,
}) => {
  const key = "the key of both phones";
  const ai = { enabled: true, baseUrl: "http://127.0.0.1:1/v1", model: "m" };
  const { file } = await backup(request, { ...ai, apiKey: "sk-typed" }, key);
  const fresh = await phone(undefined, undefined, key);
  await letIn(page.context(), fresh);
  await page.goto(fresh.url);
  await choose(page, "I have a backup", file);
  await page.getByRole("button", { name: "Restore these accounts" }).click();
  expect(await fresh.ended).toBe(0);
  const next = await phone(fresh.dir, new URL(fresh.url).host, key);
  await letIn(page.context(), next);

  const enabled = async () => {
    const answer = await page.request.get(`${next.url}/api/v1/ai/settings`);
    return (await answer.json()).enabled;
  };
  await expect(
    page.getByRole("heading", { name: "L’AI per ora è spenta" }),
  ).toBeVisible();
  await expect(page.getByText(ai.baseUrl)).toBeVisible();
  expect(await enabled()).toBe(false);
  await page.getByRole("button", { name: "Lo riconosco" }).click();
  await expect(
    page.getByRole("heading", { name: "L’AI è accesa" }),
  ).toBeVisible();
  expect(await enabled()).toBe(true);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "L’AI è accesa" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Apri CloudBank" }).click();
  await expect(page.getByText("Contanti").first()).toBeVisible();
});

/**
 * Google has put the file on the new phone. The Android app sends it to the server and puts it
 * aside; here the test does.
 */
async function bringBack(
  page: Page,
  request: APIRequestContext,
  { url, secret }: PhoneServer,
  file: Buffer,
) {
  const google = { brought: true };
  await page.exposeFunction("appHears", async (message: string) => {
    const wish = JSON.parse(message) as Record<"do" | "what", string> & {
      id: number;
    };
    if (wish.what === "aside") google.brought = false;
    if (wish.do === "backup") return JSON.stringify({ backup: google });
    const answer = await request.put(`${url}/api/v1/app/restore`, {
      data: file,
      headers: {
        Cookie: `cb_app=${secret}`,
        "Content-Type": "application/zip",
      },
    });
    const said = await answer.text();
    return JSON.stringify({ id: wish.id, status: answer.status(), said });
  });
  await page.addInitScript(() => {
    const app = new EventTarget();
    const { appHears } = window as unknown as {
      appHears(m: string): Promise<string>;
    };
    const postMessage = async (m: string) => {
      const data = await appHears(m);
      app.dispatchEvent(new MessageEvent("message", { data }));
    };
    Object.assign(window, {
      cloudbankApp: Object.assign(app, { postMessage }),
    });
  });
  return google;
}

test("a backup that Google has brought is offered, and comes back only when asked", async ({
  page,
  request,
}) => {
  const { file } = await backup(request);
  const fresh = await phone();
  await letIn(page.context(), fresh);
  const google = await bringBack(page, request, fresh, file);
  const found = page.getByRole("heading", { name: "We found your backup" });
  await page.goto(fresh.url);
  await expect(found).toBeVisible();
  await expect(page.getByRole("definition").first()).toHaveText(
    "2 transactions",
  );
  await page.reload(); // nobody has decided
  await expect(found).toBeVisible();
  expect(google.brought).toBe(true);

  await page.getByRole("button", { name: "Restore these accounts" }).click();
  expect(await fresh.ended).toBe(0);
  const next = await phone(fresh.dir, new URL(fresh.url).host);
  await letIn(page.context(), next);
  await expect(
    page.getByRole("heading", { name: "I tuoi conti sono tornati" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Apri CloudBank" }).click();
  await expect(page.getByText("Contanti").first()).toBeVisible();
});

test("who starts from scratch goes on without the backup that Google has brought", async ({
  page,
  request,
}) => {
  const { file } = await backup(request);
  const fresh = await phone();
  await letIn(page.context(), fresh);
  const google = await bringBack(page, request, fresh, file);
  await page.goto(fresh.url);
  await page.getByRole("button", { name: "Start from scratch" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(
    page.getByRole("heading", { name: "Create your first wallet" }),
  ).toBeVisible();
  expect(google.brought).toBe(false);
  await expect // the server has let the file go
    .poll(() => readdirSync(join(fresh.dir, "restore")))
    .toEqual([]);
});

// The person had gone on from the first page, so there is somebody on the phone already.
test("a backup comes back from the first-wallet page, instead of who was there", async ({
  page,
  request,
}) => {
  const { file } = await backup(request);
  const fresh = await phone();
  await letIn(page.context(), fresh);
  await page.goto(fresh.url);
  const wallet = page.getByRole("heading", {
    name: "Create your first wallet",
  });
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(wallet).toBeVisible();
  // The next start of the app is on the same page.
  await page.goto(fresh.url);
  await expect(wallet).toBeVisible();

  for (const leave of [
    () => page.goBack(),
    () => page.getByRole("button", { name: "Back to the start" }).click(),
  ]) {
    await choose(page, "I have a backup", file.subarray(0, file.length / 2));
    await expect(
      page.getByRole("heading", { name: "This file cannot be used" }),
    ).toBeVisible();
    await leave();
    await expect(wallet).toBeVisible();
  }

  await choose(page, "I have a backup", file);
  await page.getByRole("button", { name: "Restore these accounts" }).click();
  await expect(
    page.getByRole("progressbar", { name: "Putting your accounts back…" }),
  ).toBeVisible();
  expect(await fresh.ended).toBe(0);
  const next = await phone(fresh.dir, new URL(fresh.url).host);
  await letIn(page.context(), next);
  await expect(
    page.getByRole("heading", { name: "I tuoi conti sono tornati" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Apri CloudBank" }).click();
  await expect(page.getByText("Contanti").first()).toBeVisible();
  // Nothing is left of the person that "Continue" had made: the server starts with one only.
  expect(readdirSync(join(fresh.dir, "restore"))).toEqual([]);
  const me = await page.request.get(`${next.url}/api/v1/auth/me`);
  expect((await me.json()).locale).toBe("it");
});
