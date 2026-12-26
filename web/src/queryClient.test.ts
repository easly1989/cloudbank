import { beforeEach, describe, expect, it, vi } from "vitest";

import { AFTER_LOGIN } from "./afterLogin";
import { api, ApiError } from "./api/core";
import {
  failsThePage,
  LIVE_REFETCH_MS,
  makeQueryClient,
  sessionLost,
  signedOut,
} from "./queryClient";

describe("failsThePage", () => {
  const query = (data: unknown) => ({ state: { data } }) as Parameters<typeof failsThePage>[1];

  it("fails the page on a server or network error before any data", () => {
    expect(failsThePage(new ApiError(500, "boom"), query(undefined))).toBe(true);
    expect(failsThePage(new ApiError(503, "unavailable"), query(undefined))).toBe(true);
    expect(failsThePage(new TypeError("Failed to fetch"), query(undefined))).toBe(true);
  });

  it("keeps what is on screen when a refetch fails", () => {
    expect(failsThePage(new ApiError(500, "boom"), query([]))).toBe(false);
  });

  it("leaves 4xx answers to their components, and a 401 to sign-in", () => {
    // 502: a service CloudBank calls (a mailbox, a bank) did not answer.
    for (const s of [400, 401, 403, 404, 409, 429, 502]) {
      expect(failsThePage(new ApiError(s, "x"), query(undefined))).toBe(false);
    }
  });
});

describe("occurrence_moved", () => {
  it("reloads the wallet's data, which was out of date", async () => {
    const qc = makeQueryClient();
    qc.setQueryData(["schedules", 7], []);
    const run = (code: string) =>
      qc
        .getMutationCache()
        .build(qc, { mutationFn: () => Promise.reject(new ApiError(409, "x", code)) })
        .execute(undefined)
        .catch(() => {});
    await run("duplicate");
    expect(qc.getQueryState(["schedules", 7])!.isInvalidated).toBe(false);
    await run("occurrence_moved");
    expect(qc.getQueryState(["schedules", 7])!.isInvalidated).toBe(true);
  });
});

describe("sessionLost", () => {
  const signedIn = () => {
    const qc = makeQueryClient();
    qc.setQueryData(["me"], { id: 1, username: "ada" });
    qc.setQueryData(["setup-status"], { needsSetup: false });
    qc.setQueryData(["register", 7], [{ id: 1 }]);
    return qc;
  };
  beforeEach(() => {
    sessionStorage.clear();
    history.replaceState(null, "", "/reports?tab=trend");
  });

  it("signs out, drops the wallet's data and keeps the way back", () => {
    const qc = signedIn();
    sessionLost(qc, new ApiError(401, "authentication required", "unauthorized"));
    expect(qc.getQueryData(["me"])).toBeNull();
    expect(qc.getQueryData(["register", 7])).toBeUndefined();
    expect(qc.getQueryData(["setup-status"])).toEqual({ needsSetup: false });
    expect(JSON.parse(sessionStorage.getItem(AFTER_LOGIN)!).path).toBe("/reports?tab=trend");
  });

  it("leaves a wrong password, a proxy's 401 and other errors alone", () => {
    for (const err of [
      new ApiError(401, "invalid username or password", "invalid_credentials"),
      new ApiError(401, "Unauthorized"),
      new ApiError(500, "boom", "internal"),
      new Error("network"),
    ]) {
      const qc = signedIn();
      sessionLost(qc, err);
      expect(qc.getQueryData(["me"])).toEqual({ id: 1, username: "ada" });
      expect(qc.getQueryData(["register", 7])).toEqual([{ id: 1 }]);
    }
    expect(sessionStorage.getItem(AFTER_LOGIN)).toBeNull();
  });

  it("keeps a way back already asked for", () => {
    sessionStorage.setItem(AFTER_LOGIN, JSON.stringify({ path: "/settings/account", at: 1 }));
    sessionLost(signedIn(), new ApiError(401, "authentication required", "unauthorized"));
    expect(JSON.parse(sessionStorage.getItem(AFTER_LOGIN)!).path).toBe("/settings/account");
  });

  it("does nothing when nobody is signed in", () => {
    const qc = makeQueryClient();
    sessionLost(qc, new ApiError(401, "authentication required", "unauthorized"));
    expect(sessionStorage.getItem(AFTER_LOGIN)).toBeNull();
  });

  it("is what signing out does too, so the next person sees nothing of it", () => {
    const qc = signedIn();
    qc.setQueryData(["wallets"], [{ id: 7 }]);
    signedOut(qc);
    expect(qc.getQueryData(["me"])).toBeNull();
    expect(qc.getQueryData(["wallets"])).toBeUndefined();
    expect(qc.getQueryData(["setup-status"])).toEqual({ needsSetup: false });
    expect(sessionStorage.getItem(AFTER_LOGIN)).toBeNull();
  });

  it("does not retry a 401", () => {
    const retry = makeQueryClient().getDefaultOptions().queries?.retry as (
      n: number,
      e: unknown,
    ) => boolean;
    expect(retry(0, new ApiError(401, "x", "unauthorized"))).toBe(false);
    expect(retry(0, new ApiError(500, "x"))).toBe(true);
    expect(retry(1, new ApiError(500, "x"))).toBe(false);
  });
});

describe("makeQueryClient", () => {
  const defaults = makeQueryClient().getDefaultOptions().queries;
  const intervalFor = (...key: unknown[]) => {
    const fn = defaults?.refetchInterval as unknown as (q: { queryKey: unknown[] }) => unknown;
    return fn({ queryKey: key });
  };

  it("refetches when the tab regains focus or the network returns", () => {
    const onFocus = defaults?.refetchOnWindowFocus as unknown as (q: {
      queryKey: unknown[];
    }) => unknown;
    // Live data even when it is seconds old (#849), the rest once stale.
    expect(onFocus({ queryKey: ["register", 1] })).toBe("always");
    expect(onFocus({ queryKey: ["payees", 1] })).toBe(true);
    expect(defaults?.refetchOnReconnect).toBe(true);
  });

  it("polls the data the server changes behind the page's back", () => {
    for (const root of ["register", "accounts", "dashboard", "review", "bills"]) {
      expect(intervalFor(root, 1)).toBe(LIVE_REFETCH_MS);
    }
  });

  it("leaves reference data alone", () => {
    for (const root of ["categories", "payees", "me", "version"]) {
      expect(intervalFor(root, 1)).toBe(false);
    }
  });

  it("reuses an answer for 30 s, and a wallet write makes the live data stale (#831)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    const qc = makeQueryClient();
    expect(qc.getDefaultOptions().queries?.staleTime).toBe(LIVE_REFETCH_MS);
    const stale = () =>
      [["register", 1], ["payee-activity", 1, "2026-01"], ["me"]].map(
        (k) => qc.getQueryState(k)?.isInvalidated,
      );
    const fresh = () => {
      for (const k of [["register", 1], ["payee-activity", 1, "2026-01"], ["me"]])
        qc.setQueryData(k, []);
    };
    fresh();
    // Not a wallet write: the user's settings, and a wallet POST that only reads.
    await api.patch("/api/v1/auth/me", { preferences: {} });
    await api.post("/api/v1/wallets/1/assignments/test", {});
    await api.post("/api/v1/wallets/1/import/csv/preview", {});
    expect(stale()).toEqual([false, false, false]);
    // A wallet write, the wallet's own settings included: its data goes stale.
    await api.post("/api/v1/wallets/1/transactions", {});
    expect(stale()).toEqual([true, true, false]);
    fresh();
    await api.patch("/api/v1/wallets/1", { schedulePostMonths: 2 });
    expect(stale()).toEqual([true, true, false]);
    vi.unstubAllGlobals();
  });
});
