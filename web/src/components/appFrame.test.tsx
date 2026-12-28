import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, describe, expect, it } from "vitest";

import { API_DOCS_URL, DONATE_URL } from "../aboutLinks";
import { AuthProvider } from "../auth/AuthProvider";
import i18n, { i18nReady } from "../i18n";
import { AppFooter } from "./AppFooter";
import { SidebarFoot } from "./SidebarFoot";

// What the footer and the sidebar's foot lose in the Android app (#1012), and
// keep on every other server.
beforeAll(async () => {
  await i18nReady;
});

function renderFrame(app: boolean, compact: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(["setup-status"], { needsSetup: false, ...(app && { app }) });
  client.setQueryData(["me"], { id: 1, username: "alice" });
  client.setQueryData(["version"], { version: "1.0.0" });
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={client}>
        <AuthProvider>
          <MemoryRouter>
            <AppFooter compact={compact} />
            <SidebarFoot railMode={false} onToggleCollapse={() => {}} />
          </MemoryRouter>
        </AuthProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  if (compact) fireEvent.click(screen.getByRole("button", { name: i18n.t("app.links") }));
}

const links = () => [...document.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "");

describe.each([
  ["a wide", false],
  ["a phone's", true],
])("%s footer and the sidebar's foot", (_, compact) => {
  it("show donations, API docs, the name and sign-out on a server", async () => {
    renderFrame(false, compact);
    expect(links()).toEqual(expect.arrayContaining([DONATE_URL, API_DOCS_URL]));
    fireEvent.click(screen.getByRole("button", { name: /alice/ }));
    expect(
      await screen.findByRole("menuitem", { name: i18n.t("actions.signOut") }),
    ).toBeInTheDocument();
  });

  it("show none of them in the app", () => {
    renderFrame(true, compact);
    expect(links()).not.toContain(DONATE_URL);
    expect(links()).not.toContain(API_DOCS_URL);
    expect(screen.queryByText("alice")).toBeNull();
    expect(screen.queryByRole("button", { name: /alice/ })).toBeNull();
    // The rest of the frame stays.
    expect(screen.getByRole("link", { name: i18n.t("nav.settings") })).toBeInTheDocument();
  });
});
