import http from "node:http";
import type { AddressInfo } from "node:net";

import { expect, test } from "@playwright/test";

// The app can be installed when a sign-in proxy protects its address (#ISSUE).
// Browsers fetch the web manifest without cookies unless the page says
// otherwise; the proxy then answers with its login page, and Chrome refuses to
// install. The proxy here lets through only requests with its session cookie.

test("the manifest is readable behind a sign-in proxy", async ({
  browser,
  baseURL,
}) => {
  const target = new URL(baseURL!);
  const proxy = http.createServer((req, res) => {
    if (!req.headers.cookie?.includes("proxy_session=1")) {
      res.writeHead(302, { location: "http://127.0.0.1:9/login" });
      res.end();
      return;
    }
    const upstream = http.request(
      {
        host: target.hostname,
        port: target.port || 80,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (r) => {
        res.writeHead(r.statusCode!, r.headers);
        r.pipe(res);
      },
    );
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const context = await browser.newContext();
  try {
    await context.addCookies([
      { name: "proxy_session", value: "1", url: origin },
    ]);
    const page = await context.newPage();
    await page.goto(`${origin}/`);
    const cdp = await context.newCDPSession(page);
    const { data } = await cdp.send("Page.getAppManifest");
    expect(JSON.parse(data || "{}").name).toBe("CloudBank");
  } finally {
    await context.close();
    proxy.closeAllConnections();
    proxy.close();
  }
});
