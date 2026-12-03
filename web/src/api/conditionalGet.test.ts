import { afterEach, describe, expect, it, vi } from "vitest";

import { api, forgetAnswers } from "./core";

// A wallet's GETs send back the ETag they got, and a 304 answers with what the
// client kept (#830). Nothing else is kept, and signing out forgets it all.

function stubServer(etag: string, body: unknown) {
  const sent: (string | null)[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path: string, init?: RequestInit) => {
      const asked = new Headers(init?.headers).get("If-None-Match");
      sent.push(asked);
      if (asked === etag) return new Response(null, { status: 304, headers: { ETag: etag } });
      return new Response(JSON.stringify(body), { status: 200, headers: { ETag: etag } });
    }),
  );
  return sent;
}

afterEach(() => {
  forgetAnswers();
  vi.unstubAllGlobals();
});

describe("conditional GETs", () => {
  it("answers a 304 with the body it kept", async () => {
    const sent = stubServer('"w1.s1"', { rows: [1, 2] });
    const path = "/api/v1/wallets/7/accounts";
    const first = await api.get(path);
    const second = await api.get(path);
    expect(second).toEqual({ rows: [1, 2] });
    expect(second).toBe(first);
    expect(sent).toEqual([null, '"w1.s1"']);
  });

  it("keeps nothing outside a wallet, and forgets at sign-out", async () => {
    const sent = stubServer('"x"', { ok: true });
    await api.get("/api/v1/auth/me");
    await api.get("/api/v1/auth/me");
    await api.get("/api/v1/wallets/7/tags");
    forgetAnswers();
    await api.get("/api/v1/wallets/7/tags");
    expect(sent).toEqual([null, null, null, null]);
  });

  it("keeps nothing that was asked for before a sign-out", async () => {
    const sent = stubServer('"y"', { ok: true });
    const path = "/api/v1/wallets/7/tags";
    const pending = api.get(path);
    forgetAnswers();
    await pending;
    await api.get(path);
    expect(sent).toEqual([null, null]);
  });
});
