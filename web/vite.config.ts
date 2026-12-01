/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

// The production build is emitted into the Go server's embed directory so the
// single binary can serve the SPA. In dev, /api and /healthz are proxied to the
// Go backend on :8080.
export default defineConfig({
  // The public demo (#420) is a build of its own: CB_DEMO=1 turns on the demo's
  // screens, and a normal build folds every one of them away.
  define: {
    __DEMO__: JSON.stringify(process.env.CB_DEMO === "1"),
  },
  plugins: [
    react(),
    // Installable PWA: a web manifest plus a Workbox service worker that
    // precaches the built app shell so it loads offline. A new build waits
    // (`prompt`) until the person chooses Update in the notice main.tsx
    // registers it with: swapping it in under an open page broke it (#578).
    // The SW never serves the SPA shell
    // for /api or /healthz, and it deliberately does NOT cache API responses —
    // stale financial data is worse than an honest offline error, so the shell
    // loads offline while data still needs the network.
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      includeAssets: ["logo.svg", "apple-touch-icon-180x180.png"],
      // The manifest is public/manifest.webmanifest, served by the server in
      // the reader's language (internal/webui, #702). A generated one would be
      // precached by the service worker, which would answer in English for good.
      manifest: false,
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        // A language is fetched the first time it is used, not with the shell:
        // precaching would download all of them on install (#608). Once used,
        // it is kept, so the app still speaks it offline. The names carry the
        // content hash, so a kept file is never stale. English is the
        // fallback, so it is precached like the shell (#835).
        globIgnores: ["**/locale-!(en-*).js"],
        runtimeCaching: [
          {
            urlPattern: /\/assets\/locale-[^/]+\.js$/,
            handler: "CacheFirst",
            options: {
              cacheName: "cloudbank-locales",
              expiration: { maxEntries: 20 },
            },
          },
        ],
        navigateFallback: "index.html",
        // API and health checks must reach the network, never the SPA shell.
        // A page reloaded with ?reauth= must reach the network, so a sign-in
        // proxy in front can send it to its portal (#774, api/core.ts).
        navigateFallbackDenylist: [/^\/api/, /^\/healthz/, /[?&]reauth=/],
        cleanupOutdatedCaches: true,
        // Add the Web Push handlers to the generated service worker.
        importScripts: ["push-sw.js"],
      },
    }),
  ],
  build: {
    outDir: "../server/internal/webui/dist",
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        // Split large third-party libraries into their own long-cacheable
        // vendor chunks, so navigations reuse cached vendor code. Pages
        // themselves are code-split via React.lazy.
        codeSplitting: {
          groups: [
            // One chunk per translation, English too, named so the service
            // worker can tell them apart (src/i18n/index.ts).
            {
              name: (id) => {
                const locale = /[\\/]i18n[\\/]locales[\\/]([\w-]+)\.json$/.exec(id);
                return locale ? `locale-${locale[1]}` : null;
              },
              priority: 3,
            },
            // A vendor chunk holds only what the first page needs ($initial:
            // imported by the entry, not by a lazy page). What only a lazy page
            // uses (the register's table, the layout editor's drag and drop,
            // ECharts) goes with the pages that use it (#835).
            {
              name: "react",
              test: /[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/,
              tags: ["$initial"],
              priority: 2,
            },
            {
              name: "mantine",
              test: /[\\/]node_modules[\\/]@mantine[\\/]/,
              tags: ["$initial"],
              priority: 1,
            },
            {
              name: "tanstack",
              test: /[\\/]node_modules[\\/]@tanstack[\\/]/,
              tags: ["$initial"],
              priority: 1,
            },
            {
              name: "icons",
              test: /[\\/]node_modules[\\/]@tabler[\\/]/,
              tags: ["$initial"],
              priority: 1,
            },
            {
              name: "i18n",
              test: /[\\/]node_modules[\\/][\w-]*i18next/,
              tags: ["$initial"],
              priority: 1,
            },
            { name: "echarts", test: /[\\/]node_modules[\\/](echarts|zrender)[\\/]/ },
            { name: "dndkit", test: /[\\/]node_modules[\\/]@dnd-kit[\\/]/ },
            // The rest of a library, for the pages, in one file each: left to
            // itself the bundler makes dozens of tiny shared files, and on a
            // slow phone each costs a round trip.
            {
              name: "table",
              test: /[\\/]node_modules[\\/]@tanstack[\\/](react-table|table-core|react-virtual|virtual-core)[\\/]/,
            },
            {
              name: "mantine-pages",
              test: /[\\/]node_modules[\\/](@mantine|react-number-format)[\\/]/,
            },
            { name: "icons-pages", test: /[\\/]node_modules[\\/]@tabler[\\/]/ },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:8080",
      "/healthz": "http://localhost:8080",
    },
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: "./src/test/setup.ts",
    css: false,
  },
});
