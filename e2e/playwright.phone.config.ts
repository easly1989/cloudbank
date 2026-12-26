import { defineConfig } from "@playwright/test";

import base from "./playwright.config";

// The server inside the Android app (#1003) is started by its test, as the app
// does: E2E_PHONE_BINARY is a server built with the Go tag "phone". See the
// e2e-phone job in .github/workflows/ci.yml.
export default defineConfig({
  ...base,
  testDir: "./phone",
  use: { ...base.use, trace: "off", video: "off" },
});
