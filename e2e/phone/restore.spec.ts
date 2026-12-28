import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { letIn, type PhoneServer, startPhone } from "./server";

const dirs: string[] = [];
const running: PhoneServer[] = [];
const phone = async (dir?: string, address?: string) => {
  if (!dir) dirs.push((dir = mkdtempSync(join(tmpdir(), "cloudbank-phone-"))));
  const server = await startPhone(dir, address);
  running.push(server);
  return { ...server, dir };
};

test.afterEach(async () => {
  for (const server of running.splice(0)) await server.stop();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

// #1043: a phone's backup, and another phone that nobody has used.
test("a backup comes back on a new phone, and the page says so once", async ({
  page,
  request,
}) => {
  const old = await phone();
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
  await send("POST", "/app/backup");
  const file = readFileSync(join(old.dir, "backup", "cloudbank.zip"));

  const fresh = await phone();
  await letIn(page.context(), fresh);
  await page.goto(fresh.url);
  const choose = async (button: string, buffer: Buffer) => {
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: button }).click();
    await (
      await chooser
    ).setFiles({
      name: "CloudBank.zip",
      mimeType: "application/zip",
      buffer,
    });
  };
  await choose("I have a backup", file.subarray(0, file.length / 2));
  await expect(
    page.getByRole("heading", { name: "This file cannot be used" }),
  ).toBeVisible();
  await choose("Choose another file", file);
  await expect(
    page.getByRole("heading", { name: "Is this the right backup?" }),
  ).toBeVisible();
  await expect(page.getByRole("definition").first()).toHaveText(
    "2 transactions",
  );
  // The phone's Back leaves the file, and the first page is as before.
  await page.goBack();
  await expect(page.getByRole("button", { name: "Continue" })).toBeEnabled();

  await choose("I have a backup", file);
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
    page.getByText("1 portafoglio e 2 movimenti, fino al 15 gennaio."),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Apri CloudBank" }).click();
  await expect(page.getByText("Contanti").first()).toBeVisible();
  await page.goto(`${next.url}/transactions?account=${account.id}`);
  await expect(page.getByText("Latte").first()).toBeVisible();
});
