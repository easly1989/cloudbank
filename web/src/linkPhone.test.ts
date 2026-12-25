import { afterEach, describe, expect, it, vi } from "vitest";

import { appLink, parseLink } from "./linkPhone";

const as = (ua: string) => vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
afterEach(() => vi.restoreAllMocks());

const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 8) Chrome/143.0.0.0 Mobile Safari/537.36";
const DESKTOP_SITE = "Mozilla/5.0 (X11; Linux x86_64) Chrome/143.0.0.0 Safari/537.36";
const END =
  "#Intent;scheme=io.github.easly1989.cloudbank;package=io.github.easly1989.cloudbank;end";

describe("the address that opens the app", () => {
  it.each([ANDROID, DESKTOP_SITE])("names the app's package on Android: %s", (ua) => {
    as(ua);
    expect(appLink("s-1", { code: "abc_-9" })).toBe(`intent://linked?code=abc_-9&state=s-1${END}`);
    expect(appLink("s-1", { error: "cancelled" })).toBe(
      `intent://linked?error=cancelled&state=s-1${END}`,
    );
  });

  it("is the app's own scheme elsewhere", () => {
    as("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0.0.0 Safari/537.36");
    expect(appLink("s-1", { code: "abc" })).toBe(
      "io.github.easly1989.cloudbank://linked?code=abc&state=s-1",
    );
  });

  it("lets nothing in the state add to the intent", () => {
    const evil = "x#Intent;package=com.evil;S.browser_fallback_url=https://evil.example;end";
    const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
    // The page refuses such a request; were it to pass, it stays inside the query.
    expect(parseLink(`?challenge=${challenge}&state=${encodeURIComponent(evil)}`)).toBeNull();
    as(ANDROID);
    const link = appLink(evil, { code: "abc" });
    expect(link.endsWith(END)).toBe(true);
    expect(link.slice(0, -END.length)).not.toMatch(/[#;]/);
  });
});
