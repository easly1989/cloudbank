import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import i18n from "../i18n";
import { AuthCard } from "./AuthCard";

vi.mock("../api/client", async (orig) => ({
  ...(await orig<typeof import("../api/client")>()),
  getVersion: () => Promise.resolve({ version: "1.0.0" }),
}));

// The language and the colours have tests of their own; here they only stand.
vi.mock("./ColorSchemeToggle", () => ({
  ColorSchemeToggle: () => <button type="button">Colours</button>,
}));
vi.mock("./LanguageSwitcher", () => ({
  LanguageSwitcher: () => <button type="button">Language</button>,
}));

const original = window.matchMedia;
afterEach(() => {
  window.matchMedia = original;
});
const onPhone = () => {
  window.matchMedia = ((query: string) => ({
    ...original(query),
    matches: query === "(max-width: 47.99em)",
  })) as typeof window.matchMedia;
};

function show(bar = false) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineProvider>
        <AuthCard title="Sign in to CloudBank" subtitle="Hello" w={360} bar={bar}>
          <button type="button">Sign in</button>
        </AuthCard>
      </MantineProvider>
    </QueryClientProvider>,
  );
}

describe("AuthCard", () => {
  beforeAll(() => i18n.changeLanguage("en"));

  it("is a card in the middle on a wide screen, with no footer of its own", () => {
    show();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Sign in to CloudBank");
    expect(screen.getByRole("main")).toContainElement(
      screen.getByRole("button", { name: "Sign in" }),
    );
    expect(screen.queryByRole("contentinfo")).toBeNull();
  });

  it("fills a phone: the name on top, the form, the footer's one line at the end", () => {
    onPhone();
    show();
    expect(screen.getByText("CloudBank")).toBeInTheDocument();
    const main = screen.getByRole("main");
    expect(within(main).getByRole("heading", { level: 1 })).toHaveTextContent(
      "Sign in to CloudBank",
    );
    expect(within(main).getByText("Hello")).toBeInTheDocument();
    expect(within(main).getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    // The language and the colours sit over the footer's line, not in the form.
    const foot = screen.getByRole("contentinfo");
    expect(within(foot).getByRole("button", { name: "Language" })).toBeInTheDocument();
    expect(within(main).queryByRole("button", { name: "Colours" })).toBeNull();
  });

  it("gives the first wallet the top bar with its name, and no footer", () => {
    onPhone();
    show(true);
    const banner = screen.getByRole("banner");
    expect(within(banner).getByRole("heading", { level: 1 })).toHaveTextContent(
      "Sign in to CloudBank",
    );
    expect(screen.queryByText("CloudBank")).toBeNull();
    expect(screen.queryByRole("contentinfo")).toBeNull();
  });
});
