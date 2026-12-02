// Lists the API calls one cold page load makes, with how long each took,
// and marks the ones asked for twice (#832).
//   node calls.mjs <base> <path> [creds.json]
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const { chromium } = await import(
  pathToFileURL(resolve(here, "../../../e2e/node_modules/playwright/index.mjs")).href
);

const [BASE, path = "/", credsPath] = process.argv.slice(2);
if (!BASE) throw new Error("usage: node calls.mjs <base> <path> [creds.json]");
const H = { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" };

const browser = await chromium.launch();
const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });
const api = ctx.request;
if (credsPath) {
  const r = await api.post(BASE + "/api/v1/auth/login", { headers: H, data: JSON.parse(readFileSync(credsPath, "utf8")) });
  if (!r.ok()) throw new Error(`login ${r.status()}`);
} else {
  const r = await api.post(BASE + "/api/v1/demo/session", { headers: H });
  if (!r.ok()) throw new Error(`demo session ${r.status()}`);
}
// The PATCH replaces the preferences, so keep what is there: a dropped
// dashboard layout makes the page save one, a write a reader never sees.
const me = await (await api.get(BASE + "/api/v1/auth/me", { headers: H })).json();
await api.patch(BASE + "/api/v1/auth/me", {
  headers: H,
  data: { preferences: { ...me.preferences, tutorialSeen: true, tourOffers: false, demoNoticeSeen: true } },
});
const wallets = await (await api.get(BASE + "/api/v1/wallets", { headers: H })).json();
await ctx.addInitScript((id) => localStorage.setItem("cb.currentWalletId", String(id)), wallets[0].id);

const page = await ctx.newPage();
const calls = [];
page.on("requestfinished", (req) => {
  if (!req.url().includes("/api/")) return;
  const t = req.timing();
  calls.push({ url: `${req.method()} ${req.url().replace(BASE, "")}`, ms: Math.round(t.responseEnd - t.requestStart) });
});
await page.goto(BASE + path);
await page.waitForLoadState("networkidle");
await page.waitForTimeout(2000);
await browser.close();

const seen = new Map();
for (const c of calls) seen.set(c.url, (seen.get(c.url) ?? 0) + 1);
for (const c of calls) console.log(`${String(c.ms).padStart(5)} ms ${seen.get(c.url) > 1 ? "x" + seen.get(c.url) : "  "} ${c.url}`);
console.log(`${calls.length} calls, ${[...seen.values()].filter((n) => n > 1).length} asked for more than once`);
