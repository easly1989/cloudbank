import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { NOTIFICATION_PREFERENCES_KEY } from "../../api/client";
import i18n, { i18nReady } from "../../i18n";
import { NotificationChannelSection } from "./NotificationsPages";

vi.mock("./rowContext", () => ({
  HINT_VALUES: {},
  useRowContext: () => ({ demo: false, app: true }),
}));

// The bell's events in the Android app (#1012): none that cannot happen there.
beforeAll(async () => {
  await i18nReady;
});

const events = [
  ["security", "new_device"],
  ["security", "two_factor_off"],
  ["security", "new_api_token"],
  ["problems", "bank_sync_failed"],
  ["problems", "consent_expiring"],
  ["problems", "mail_stopped"],
  ["problems", "mail_unrecognized"],
  ["problems", "review_waiting"],
  ["bills", "bills"],
].map(([group, kind]) => ({ group, kind, channels: { inapp: true } }));

function renderBell(app: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(["setup-status"], { needsSetup: false, ...(app && { app }) });
  client.setQueryData(NOTIFICATION_PREFERENCES_KEY, { events });
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <NotificationChannelSection />
        </MemoryRouter>
      </QueryClientProvider>
    </MantineProvider>,
  );
}

const kind = (k: string) => i18n.t(`notif.kind.${k}`);

describe("the bell's events", () => {
  it("are all there on a server", () => {
    renderBell(false);
    expect(screen.getByText(i18n.t("notif.group.security"))).toBeInTheDocument();
    expect(document.body).toHaveTextContent(kind("bank_sync_failed"));
    expect(document.body).toHaveTextContent(kind("review_waiting"));
  });

  it("leave out in the app what cannot happen there, and the empty group", () => {
    renderBell(true);
    expect(screen.queryByText(i18n.t("notif.group.security"))).toBeNull();
    for (const { kind: k } of events.slice(0, 7)) {
      expect(document.body).not.toHaveTextContent(kind(k));
    }
    expect(document.body).toHaveTextContent(kind("review_waiting"));
    expect(document.body).toHaveTextContent(kind("bills"));
  });
});
