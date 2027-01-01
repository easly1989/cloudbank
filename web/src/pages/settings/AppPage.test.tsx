import { MantineProvider } from "@mantine/core";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { LICENCES_URL, SOURCE_URL } from "../../aboutLinks";
import { setupStatusQuery } from "../../bootQueries";
import { i18nReady } from "../../i18n";
import { makeQueryClient } from "../../queryClient";
import type { PhoneBackup, PhoneReminders } from "../../saveFile";
import { AppSection } from "./AppPage";

vi.mock("../../wallet/WalletProvider", () => ({
  useWallet: () => ({ wallets: [{ id: 1 }, { id: 2 }] }),
}));

beforeAll(() => i18nReady);

function open(app: boolean) {
  const qc = makeQueryClient();
  qc.setQueryData(setupStatusQuery.queryKey, { needsSetup: false, app });
  qc.setQueryData(["version"], { version: "3.22.0" });
  render(
    <QueryClientProvider client={qc}>
      <MantineProvider>
        <MemoryRouter initialEntries={["/settings/app"]}>
          <Routes>
            <Route path="/settings/app" element={<AppSection />} />
            <Route path="/settings/home" element={<p>home</p>} />
          </Routes>
        </MemoryRouter>
      </MantineProvider>
    </QueryClientProvider>,
  );
}

it("says where the accounts are and what the app is, and nothing of backups without the app's side", () => {
  open(true);
  expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual([
    "Where the accounts are",
    "About",
  ]);
  for (const text of ["On this phone", "2 wallets", "3.22.0"]) screen.getByText(text);
  screen.getByText(/^AGPL-3.0/);
  expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
    LICENCES_URL,
    SOURCE_URL,
  ]);
  expect(screen.queryAllByRole("button")).toEqual([]);
});

it("is not there in a browser", () => {
  open(false);
  screen.getByText("home");
});

/** The app's side of the page: it keeps what it is asked, and tell says something to the page. */
function shell() {
  const hearing = new Set<(e: MessageEvent<string>) => void>();
  const asked: { do: string; what: string }[] = [];
  vi.stubGlobal("cloudbankApp", {
    postMessage: (m: string) => asked.push(JSON.parse(m) as (typeof asked)[number]),
    addEventListener: (_: string, hear: (e: MessageEvent<string>) => void) => hearing.add(hear),
    removeEventListener: (_: string, hear: (e: MessageEvent<string>) => void) =>
      hearing.delete(hear),
  });
  const tell = (said: object) =>
    act(() => {
      for (const hear of hearing) hear({ data: JSON.stringify(said) } as MessageEvent<string>);
    });
  const of = (name: string) => asked.filter((a) => a.do === name).map((a) => a.what);
  return { of, tell };
}

describe("the morning reminder", () => {
  const off = { on: false, asking: false, blocked: false, today: false };
  const server = vi.fn();
  let app: ReturnType<typeof shell>;
  const reminders = (state: Partial<PhoneReminders>) => {
    app = shell();
    vi.stubGlobal("fetch", server);
    open(true);
    expect(app.of("reminders")).toEqual(["state"]);
    app.tell({ reminders: { ...off, ...state } });
  };
  const answer = (body: unknown, status = 200) =>
    server.mockResolvedValueOnce(
      new Response(status === 204 ? null : JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
    );
  beforeEach(() => server.mockReset());
  afterEach(() => vi.unstubAllGlobals());

  const usual = "Once a day, what is due and the alerts. Also with the app closed.";
  const then = (when: string) =>
    `The next one ${when}, if there is something to remind you of. Also with the app closed.`;
  it.each<[string, Partial<PhoneReminders>, boolean, string[]]>([
    ["off", {}, false, [usual]],
    ["off in a phone that blocks it", { blocked: true }, false, [usual]],
    ["while Android asks", { on: true, asking: true, blocked: true }, true, [usual]],
    ["on", { on: true }, true, [then("tomorrow morning")]],
    ["on, before the one of today", { on: true, today: true }, true, [then("today")]],
    [
      "refused",
      { on: true, blocked: true },
      false,
      [
        "The phone blocks CloudBank’s notifications.",
        "Allow them in the phone’s settings, then come back here.",
      ],
    ],
  ])("%s", (_, state, on, lines) => {
    reminders(state);
    expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual([
      "Where the accounts are",
      "Reminders",
      "About",
    ]);
    expect(screen.getByRole<HTMLInputElement>("switch", { name: "Morning reminder" }).checked).toBe(
      on,
    );
    expect(
      [...document.querySelectorAll("#reminders [role=status] > div")].map((d) => d.textContent),
    ).toEqual(lines);
    const button = screen.queryByRole("button");
    expect(button?.textContent).toBe(lines.length > 1 ? "Open the phone’s settings" : undefined);
    if (button) {
      fireEvent.click(button);
      expect(app.of("reminders")).toEqual(["state", "settings"]);
    }
  });

  it("leaves out what the bell has before it is turned on", async () => {
    reminders({});
    answer({ items: [{ id: 41 }, { id: 7 }], unread: 2 });
    answer(null, 204);
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() => expect(app.of("reminders")).toEqual(["state", "on"]));
    expect(server.mock.calls[1][0]).toBe("/api/v1/app/reminders/seen");
    expect((server.mock.calls[1][1] as RequestInit).body).toBe('{"upTo":41}');
    app.tell({ reminders: { ...off, on: true } });
    fireEvent.click(screen.getByRole("switch"));
    expect(app.of("reminders")).toEqual(["state", "on", "off"]);
  });

  it("is not turned on when the server does not answer", async () => {
    reminders({});
    answer({ error: { code: "internal", message: "no" } }, 500);
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() => expect(server).toHaveBeenCalled());
    await act(async () => {});
    expect(app.of("reminders")).toEqual(["state"]);
  });

  it("asks once more while the phone blocks it, and keeps what waits in the bell", () => {
    reminders({ on: true, blocked: true });
    fireEvent.click(screen.getByRole("switch"));
    expect(app.of("reminders")).toEqual(["state", "on"]);
    expect(server).not.toHaveBeenCalled();
  });

  it("looks again when the person comes back from the phone's settings", () => {
    reminders({ on: true, blocked: true });
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(app.of("reminders")).toEqual(["state", "state"]);
    app.tell({ reminders: { ...off, on: true } });
    screen.getByText(then("tomorrow morning"));
  });
});

describe("the backups", () => {
  let asked: () => string[];
  let tell: (backup: Partial<PhoneBackup>) => void;

  /** The page with the app's side of it, which answers with this. */
  function backups(state: Partial<PhoneBackup>) {
    const app = shell();
    asked = () => app.of("backup");
    tell = (backup) =>
      app.tell({
        backup: {
          on: true,
          running: false,
          missing: 0,
          nobody: false,
          google: "on",
          size: 3_200_000,
          stuck: [],
          ...backup,
        },
      });
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 24, 12, 0) });
    open(true);
    expect(asked()).toEqual(["state"]);
    tell(state);
  }
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const at = (day: number, hour: number, minute: number) =>
    new Date(2026, 11, day, hour, minute).getTime();
  const words = (id: string) =>
    [...document.querySelectorAll(`#${id} [role=status] > div`)].map((d) => d.textContent);
  /** The buttons of a card; the one to press first has a star, one that does nothing now is off. */
  const buttons = (id: string) =>
    within(document.getElementById(id)!)
      .getAllByRole<HTMLButtonElement>("button")
      .map(
        (b) =>
          b.textContent + (b.dataset.variant === "filled" ? "*" : "") + (b.disabled ? " off" : ""),
      );

  it("come between where the accounts are and what the app is", () => {
    backups({ last: at(24, 8, 12), sent: at(21, 23, 0) });
    expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual([
      "Where the accounts are",
      "Automatic backup",
      "If you lose the phone",
      "About",
    ]);
    screen.getByText("Every day, in the folder CloudBank");
    expect(words("auto-backup")[0]).toMatch(/^Last: today at 0?8:12( AM)?\. The 7 newest stay\.$/);
    expect(words("sent-copy")).toEqual(["Last: 3 days ago"]);
    expect(buttons("auto-backup")).toEqual(["Back up now", "Change folder"]);
    expect(buttons("sent-copy")).toEqual(["Send a copy"]);
    screen.getByText(/^Whoever has the file can read your accounts/);
  });

  it.each<[string, Partial<PhoneBackup>, (string | RegExp)[], string[]]>([
    [
      "never made",
      {},
      ["None yet. The first is made when you leave the app."],
      ["Back up now*", "Change folder"],
    ],
    [
      "a full phone",
      { trouble: "full", last: at(22, 21, 40) },
      ["It did not work: the phone is full.", /^Last good one: December 22, 0?9:40 PM$/],
      ["Try again*", "Change folder"],
    ],
    [
      "a folder that is gone",
      { trouble: "gone", folder: "Documents" },
      ["The folder is no longer there.", "None yet."],
      ["Choose folder*", "Use CloudBank"],
    ],
    [
      "no access to the folder",
      { trouble: "access", folder: "Documents" },
      ["CloudBank can no longer use the folder.", "None yet."],
      ["Choose folder*", "Use CloudBank"],
    ],
    [
      "running",
      { running: true, missing: 2, trouble: "busy" },
      ["Backing up…"],
      ["Try again* off", "Change folder"],
    ],
    [
      "running with a folder that was not there",
      { running: true, trouble: "gone" },
      ["Backing up…"],
      ["Choose folder*", "Use CloudBank"],
    ],
    [
      "missing attachments",
      { last: at(24, 8, 12), missing: 2 },
      [/^Last: today/, "2 attachments are missing: they are no longer on the phone."],
      ["Back up now", "Change folder"],
    ],
    ["turned off", { on: false }, ["Off.", "None yet."], ["Back up now*", "Change folder"]],
  ])("say %s", (_, state, lines, pressed) => {
    backups(state);
    const said = words("auto-backup");
    expect(said).toHaveLength(lines.length);
    lines.forEach((line, i) =>
      typeof line === "string" ? expect(said[i]).toBe(line) : expect(said[i]).toMatch(line),
    );
    expect(buttons("auto-backup")).toEqual(pressed);
    expect(buttons("sent-copy")).toEqual([state.running ? "Send a copy off" : "Send a copy"]);
  });

  it.each<[string, Partial<PhoneBackup>, string[], string]>([
    [
      "gets the newest file",
      {},
      [
        "Updates by itself, usually at night. It holds only the newest file, up to 25 MB. Backup must be turned on in the phone’s settings.",
      ],
      "Send a copy",
    ],
    [
      "does not take a large file",
      { google: "tooLarge", size: 31_000_000 },
      [
        "Stopped: the file is 31 MB, and Google takes up to 25 MB.",
        "Do not count on an older copy at Google. Send one yourself.",
      ],
      "Send a copy*",
    ],
    [
      "gets nothing without a screen lock",
      { google: "noLock" },
      [
        "Stopped: the phone has no screen lock. Without one, Google could read the copy.",
        "Do not count on an older copy at Google. Send one yourself.",
      ],
      "Send a copy*",
    ],
    [
      "gets nothing when backups are off",
      { google: "off", on: false },
      [
        "Stopped: automatic backup is off.",
        "Do not count on an older copy at Google. Send one yourself.",
      ],
      "Send a copy",
    ],
  ])("say that Google %s", (_, state, lines, send) => {
    backups(state);
    expect(words("google-copy")).toEqual(lines);
    expect(buttons("sent-copy")).toEqual([send]);
  });

  it("ask for another copy after 30 days", () => {
    backups({ sent: new Date(2026, 10, 25, 9, 0).getTime() });
    expect([words("sent-copy"), buttons("sent-copy")]).toEqual([
      ["Last: 29 days ago"],
      ["Send a copy"],
    ]);
    tell({ sent: new Date(2026, 10, 24, 23, 59).getTime() });
    expect([words("sent-copy"), buttons("sent-copy")]).toEqual([
      ["Time to send one: the last is from 30 days ago."],
      ["Send a copy*"],
    ]);
    tell({ nobody: true });
    expect(words("sent-copy")).toEqual(["Never", "No app on this phone takes the file."]);
  });

  it("say what Android has put back and could not be moved", () => {
    const [old, older] = [at(22, 21, 40), new Date(2025, 11, 20).getTime()];
    const kept =
      "Android put it back on this phone, but it is not in Download/CloudBank yet. CloudBank keeps it and tries again by itself.";
    const stuck = [
      { at: old, needs: 16_000_000, full: true },
      { at: older, needs: 2000, full: false },
    ];
    backups({ on: false, stuck });
    expect(screen.getAllByRole("heading")[1]).toHaveTextContent("Returned backup");
    screen.getByText("Backup of December 22");
    screen.getByText("Backup of December 20, 2025");
    expect(words(`stuck-${old}`)).toEqual(["Not moved: the phone is full. It needs 16 MB.", kept]);
    expect(words(`stuck-${older}`)).toEqual(["Not moved.", kept]);
    // One button for all of them. It waits for the app's answer, also when that is the same again.
    const again = () => screen.getByRole<HTMLButtonElement>("button", { name: "Try again" });
    fireEvent.click(again());
    expect(asked().slice(1)).toEqual(["aside"]);
    expect(again().disabled).toBe(true);
    tell({ on: false, stuck });
    expect(again().disabled).toBe(false);
    expect(document.activeElement).toBe(again());
    fireEvent.click(again());
    tell({ on: false });
    expect(document.activeElement).toBe(screen.getByRole("switch", { name: "Automatic backup" }));
    expect(screen.queryByText("Returned backup")).toBeNull();
  });

  it("tell the app what is pressed", () => {
    backups({ last: at(24, 8, 12) });
    const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    press("Back up now");
    press("Change folder");
    press("Send a copy");
    fireEvent.click(screen.getByRole("switch", { name: "Automatic backup" }));
    tell({ on: false, trouble: "gone" });
    press("Choose folder");
    press("Use CloudBank");
    fireEvent.click(screen.getByRole("switch", { name: "Automatic backup" }));
    expect(asked().slice(1)).toEqual(["now", "folder", "send", "off", "folder", "usual", "on"]);
  });
});
