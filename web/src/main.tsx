import "@mantine/core/styles.css";
import "@mantine/notifications/styles.css";

// Typefaces are bundled, never fetched: CloudBank is self-hosted and installs as
// an offline PWA, so a webfont CDN would be both a privacy leak and a blank page
// on a plane. Latin subsets only, at the weights the design actually uses.
import "@fontsource/public-sans/latin-400.css";
import "@fontsource/public-sans/latin-500.css";
import "@fontsource/public-sans/latin-600.css";
import "@fontsource/public-sans/latin-700.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "@fontsource/ibm-plex-mono/latin-600.css";

import "./app.css";

import { Notifications } from "@mantine/notifications";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";

import { App } from "./App";
import { dropReauthParam } from "./api/core";
import { reloadOnStaleChunk, startAppUpdate } from "./appUpdate";
import { startBootQueries } from "./bootQueries";
import { ThemedMantineProvider } from "./ThemedMantineProvider";
import { AuthProvider } from "./auth/AuthProvider";
import { ConfirmProvider } from "./components/confirm";
import { PageErrorBoundary } from "./components/PageErrorBoundary";
import { UpdateNotice } from "./components/UpdateNotice";
import { i18nReady } from "./i18n";
import { makeQueryClient } from "./queryClient";
import { startPage } from "./startPage";

const queryClient = makeQueryClient();

// A new build is offered, never swapped in under a page in use (#578).
reloadOnStaleChunk();
dropReauthParam();
// The dev server has no service worker to register.
const appUpdate = import.meta.env.PROD && "serviceWorker" in navigator ? startAppUpdate() : null;

// The frame's own data is asked for now, while the language file downloads,
// instead of after the first render (#835).
startBootQueries(queryClient);
// And the page it opens on, once those have answered, rather than after the
// first render (#849).
startPage(location.pathname, queryClient);

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("root element not found");

// The language is loaded before the first render, so a page never flashes in
// English on its way to Italian (#608).
void i18nReady.then(() =>
  createRoot(rootElement).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <ThemedMantineProvider>
            {/* The last net: if the shell itself breaks, a full-page message
              instead of a blank one (#518). Pages have their own, inside it. */}
            <PageErrorBoundary fullPage>
              <ConfirmProvider>
                <Notifications />
                <UpdateNotice update={appUpdate} />
                <BrowserRouter>
                  <App />
                </BrowserRouter>
              </ConfirmProvider>
            </PageErrorBoundary>
          </ThemedMantineProvider>
        </AuthProvider>
      </QueryClientProvider>
    </StrictMode>,
  ),
);
