import { afterEach, expect, it, vi } from "vitest";

import { errorText } from "../errorText";
import i18n from "../i18n";
import { countReconciled, dismissAllDuplicatePairs, mergeRows } from "./ledger";

afterEach(() => vi.unstubAllGlobals());

// A server from before the count: chi's own 404 or 405, without a code.
it.each([
  [405, "", "The server runs an older CloudBank than this page"],
  [404, "404 page not found", "The server runs an older CloudBank than this page"],
  [
    404,
    '{"error":{"code":"not_found","message":"wallet not found"}}',
    "It is not there any more: it may have been deleted.",
  ],
])("explains a count answered with %i %s", async (status, body, says) => {
  await i18n.changeLanguage("en");
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response(body, { status }))),
  );
  const err = await countReconciled(1, [1]).catch((e: unknown) => e);
  expect(errorText(err).message).toContain(says);
});

// Each "Mark all" has a route of its own: an older server answers 404 to the
// group's, instead of marking the main list.
it.each([
  [false, "dismiss-all"],
  [true, "dismiss-probably-fine"],
])("marks all, probably fine %s, through %s", async (probablyFine, route) => {
  const fetch = vi.fn((url: string) =>
    Promise.resolve(new Response(JSON.stringify({ dismissed: url.length }), { status: 200 })),
  );
  vi.stubGlobal("fetch", fetch);
  await dismissAllDuplicatePairs(1, probablyFine);
  expect(fetch.mock.calls[0][0]).toBe(`/api/v1/wallets/1/transactions/duplicates/${route}`);
});

// A server before `keep` refuses a body with a field it does not know.
it.each([
  [[], { keepId: 2, dropId: 3, take: ["memo"] }],
  [["info"], { keepId: 2, dropId: 3, take: ["memo"], keep: ["info"] }],
])("sends what a merge keeps only when it says something: %j", async (keep, body) => {
  const fetch = vi.fn<typeof globalThis.fetch>(() =>
    Promise.resolve(new Response('{"token":"t"}', { status: 200 })),
  );
  vi.stubGlobal("fetch", fetch);
  await mergeRows(1, 2, 3, ["memo"], keep);
  expect(JSON.parse(fetch.mock.calls[0][1]?.body as string)).toEqual(body);
});
