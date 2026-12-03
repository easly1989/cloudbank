import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AI_SETTINGS_KEY } from "./api/ai";
import { startBootQueries, walletsQuery } from "./bootQueries";

function stubFetch(routes: Record<string, { status?: number; body: unknown }>) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, "");
      asked.push(path);
      const r = routes[path] ?? { status: 404, body: {} };
      return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
    }),
  );
  return asked;
}

const user = { id: 1, username: "ada", preferences: {} };
const wallets = [{ id: 7, title: "Home" }];

afterEach(() => vi.unstubAllGlobals());

describe("startBootQueries (#836)", () => {
  it("fills the frame's queries from one call", async () => {
    const asked = stubFetch({
      "/api/v1/bootstrap": {
        body: {
          setupStatus: { needsSetup: false },
          version: { version: "dev" },
          me: user,
          wallets,
          aiSettings: { enabled: false },
          notificationSettings: null,
        },
      },
    });
    const qc = new QueryClient();
    startBootQueries(qc);
    await vi.waitFor(() => expect(qc.getQueryData(["me"])).toEqual(user));
    expect(qc.getQueryData(["setup-status"])).toEqual({ needsSetup: false });
    expect(qc.getQueryData(walletsQuery.queryKey)).toEqual(wallets);
    expect(qc.getQueryData(AI_SETTINGS_KEY)).toEqual({ enabled: false });
    expect(asked).toEqual(["/api/v1/bootstrap"]);
  });

  it("signed out, asks nothing more and fills no wallets", async () => {
    const asked = stubFetch({
      "/api/v1/bootstrap": {
        body: {
          setupStatus: { needsSetup: true },
          version: { version: "dev" },
          me: null,
          wallets: null,
          aiSettings: null,
          notificationSettings: null,
        },
      },
    });
    const qc = new QueryClient();
    startBootQueries(qc);
    await vi.waitFor(() => expect(qc.getQueryState(["me"])?.status).toBe("success"));
    expect(qc.getQueryData(["me"])).toBeNull();
    expect(qc.getQueryData(["setup-status"])).toEqual({ needsSetup: true });
    expect(qc.getQueryData(["version"])).toEqual({ version: "dev" });
    expect(qc.getQueryData(walletsQuery.queryKey)).toBeUndefined();
    expect(asked).toEqual(["/api/v1/bootstrap"]);
  });

  it("asks each endpoint when the one call fails", async () => {
    const asked = stubFetch({
      "/api/v1/bootstrap": { status: 500, body: {} },
      "/api/v1/setup/status": { body: { needsSetup: false } },
      "/api/v1/auth/me": { body: user },
      "/api/v1/wallets": { body: wallets },
    });
    const qc = new QueryClient();
    startBootQueries(qc);
    await vi.waitFor(() => expect(qc.getQueryData(walletsQuery.queryKey)).toEqual(wallets));
    expect(qc.getQueryData(["me"])).toEqual(user);
    expect(asked.sort()).toEqual(
      ["/api/v1/auth/me", "/api/v1/bootstrap", "/api/v1/setup/status", "/api/v1/wallets"].sort(),
    );
  });
});
