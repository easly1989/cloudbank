import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BrowserRouter } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppBackup, AppRestore } from "../api/appRestore";
import i18n, { i18nReady } from "../i18n";
import { FirstChoicePage } from "./FirstChoicePage";
import { RestoredPage } from "./RestoreSteps";

vi.mock("../auth/useStoredLook", () => ({ useStoredLook: () => {} }));

beforeAll(() => i18nReady);

const backup: AppBackup = {
  createdAt: new Date(2026, 11, 24, 21, 40).toISOString(),
  version: "3.22.0",
  size: 3_200_000,
  attachments: 14,
  missingAttachments: 0,
  wallets: [
    { title: "Casa", transactions: 1240 },
    { title: "Vacanze", transactions: 1 },
  ],
  lastTransaction: { date: "2026-12-24", payee: "Panificio Rossi", memo: "Pane" },
  retype: [],
};

type Answer = (init?: RequestInit) => Promise<Response> | Response;
const ok = (body: unknown) => () => new Response(JSON.stringify(body), { status: 200 });
const done = () => new Response(null, { status: 204 });
const no = (status: number, code: string) => () =>
  new Response(JSON.stringify({ error: { code, message: code } }), { status });
const dead = () => Promise.reject(new TypeError("Failed to fetch"));

// The phone's server: what it answers to each request, and what it was asked.
let server: Record<string, Answer>;
let asked: string[];
let replace: ReturnType<typeof vi.fn>;

beforeEach(() => {
  history.replaceState(null, "", "/setup");
  asked = [];
  server = { "PUT /restore": ok(backup), "DELETE /restore": done };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const what = `${init?.method ?? "GET"} ${url.replace("/api/v1/app", "")}`;
      asked.push(what);
      const answer = server[what.split("?")[0]];
      if (!answer) throw new Error(`nobody answers ${what}`);
      return answer(init);
    }),
  );
  replace = vi.fn();
  vi.stubGlobal("location", { ...window.location, replace });
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 28, 12, 0) });
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  await act(() => i18n.changeLanguage("en"));
});

function open(outcome?: AppRestore["outcome"]) {
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient()}>
        <BrowserRouter>
          <FirstChoicePage outcome={outcome} />
        </BrowserRouter>
      </QueryClientProvider>
    </MantineProvider>,
  );
}
const title = (name: string) => screen.findByRole("heading", { name });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const buttons = () => screen.queryAllByRole("button").map((b) => b.textContent);
const pick = (file: Partial<File> = new File(["zip"], "CloudBank-2026-12-24.zip")) =>
  fireEvent.change(document.querySelector("input[type=file]")!, { target: { files: [file] } });

it("restores a file: what is in it, then the way to a page that knows nothing of before", async () => {
  const outcomes = [dead, ok({ outcome: "waiting" }), dead, ok({ outcome: "done" })];
  server["POST /restore/apply"] = done;
  server["GET /restore"] = () => outcomes.shift()!();
  localStorage.setItem("cb.currentWalletId", "7");
  open();
  expect(buttons()).toEqual(["Continue", "I have a backup"]);
  expect(document.querySelector("input")!.accept).toBe(".zip"); // the phone hides no file
  pick();
  await title("Is this the right backup?");
  const [, sent] = vi.mocked(fetch).mock.calls[0];
  expect(sent?.body).toBeInstanceOf(File);
  expect(new Headers(sent?.headers).get("Content-Type")).toBe("application/zip");
  screen.getByText("Backup of December 24, 2026");
  screen.getByText(/^0?9:40\sPM, 3.2 MB$/);
  expect([...document.querySelectorAll("dl > div")].map((d) => d.textContent)).toEqual([
    "Casa1,240 transactions",
    "Vacanze1 transaction",
    "Last transactionDecember 24, Panificio Rossi",
    "Attachments14",
  ]);
  screen.getByText(/so you lose nothing/);
  expect(screen.queryByText(/missing/)).toBeNull();
  expect(buttons()).toEqual(["Restore these accounts", "Choose another file"]);

  vi.useRealTimers();
  press("Restore these accounts");
  await title("Putting your accounts back…");
  screen.getByRole("progressbar", { name: "Putting your accounts back…" });
  expect(document.activeElement?.tagName).toBe("H1");
  expect(buttons()).toEqual([]);
  act(() => history.back()); // the phone's Back
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/"), { timeout: 6_000 });
  await title("Putting your accounts back…");
  expect(localStorage.length).toBe(0);
  expect(asked.slice(0, 3)).toEqual([
    "PUT /restore",
    "POST /restore/apply?ifEmpty=true",
    "GET /restore",
  ]);
  expect(asked).not.toContain("DELETE /restore");
}, 10_000);

it("tells in Italian what the drawing says, and which attachments are gone", async () => {
  await i18n.changeLanguage("it");
  server["PUT /restore"] = ok({ ...backup, missingAttachments: 2 });
  open();
  pick();
  await title("È questo il backup giusto?");
  screen.getByText("Backup del 24 dicembre 2026");
  screen.getByText("Ore 21:40, 3,2 MB");
  screen.getByText("1.240 movimenti");
  screen.getByText("24 dicembre, Panificio Rossi");
  screen.getByText(/^Mancano 2 allegati/);
});

describe("a file that is of no use", () => {
  const [other, again, start] = [
    "Choose another file",
    "Choose the file again",
    "Back to the start",
  ];
  it.each<[string, Answer, string, string[]]>([
    ["damaged", no(422, "damaged"), "This file cannot be used", [other, start]],
    ["no backup", no(422, "not_backup"), "This file cannot be used", [other, start]],
    ["unsafe", no(422, "unsafe"), "This file cannot be used", [other, start]],
    ["too large", no(422, "too_large"), "This file cannot be used", [other, start]],
    ["newer", no(422, "newer"), "Update CloudBank first", ["Update CloudBank", other]],
    ["of a server", no(422, "not_phone"), "This backup comes from a server", [other, start]],
    ["of nobody", no(422, "no_accounts"), "This backup has no accounts in it", [other, start]],
    ["for a full phone", no(507, "disk_full"), "The phone is full", [again, start]],
    ["too slow", no(408, "too_slow"), "The check did not finish", [again, start]],
    ["cut off", dead, "The check did not finish", [again, start]],
  ])("%s", async (_, answer, says, want) => {
    server["PUT /restore"] = answer;
    open();
    pick();
    await title(says);
    screen.getByText("Nothing on this phone has changed.");
    expect(buttons()).toEqual(want);
  });

  it("is not even sent when it is too large for the server", async () => {
    open();
    pick({ name: "film.zip", size: 17 * 2 ** 30 });
    await title("This file cannot be used");
    expect(asked).toEqual([]);
  });

  it("leads to the store when the app is too old", async () => {
    const postMessage = vi.fn();
    server["PUT /restore"] = no(422, "newer");
    open();
    vi.stubGlobal("cloudbankApp", { postMessage });
    pick();
    await title("Update CloudBank first");
    press("Update CloudBank");
    expect(postMessage).toHaveBeenCalledWith('{"do":"store"}');
  });
});

it("shows a day that is none as the file has it", async () => {
  const last = { ...backup.lastTransaction!, date: "2026-13-45" };
  server["PUT /restore"] = ok({ ...backup, lastTransaction: last });
  open();
  pick();
  await title("Is this the right backup?");
  screen.getByText("2026-13-45, Panificio Rossi");
});

it("stops the check when the person goes back, and has the server forget the file first", async () => {
  let stopped: AbortSignal | null | undefined;
  let forget = () => {};
  server["PUT /restore"] = (init) => {
    stopped = init?.signal;
    return new Promise(() => {});
  };
  server["DELETE /restore"] = () =>
    new Promise((resolve) => {
      forget = () => resolve(done());
    });
  open();
  pick();
  await title("Checking the file…");
  screen.getByRole("progressbar", { name: "Checking the file…" });
  expect(buttons()).toEqual(["Back to the start"]);
  press("Back to the start");
  await title("Where do you want to keep your accounts?");
  expect(stopped?.aborted).toBe(true);

  server["PUT /restore"] = ok(backup);
  pick();
  await title("Checking the file…");
  expect(asked).toEqual(["PUT /restore", "DELETE /restore"]);
  forget();
  await title("Is this the right backup?");
  act(() => history.back());
  await title("Where do you want to keep your accounts?");
  expect(asked.slice(2)).toEqual(["PUT /restore", "DELETE /restore"]);
  forget();
});

describe("a restore that does not go through", () => {
  it.each<[string, Answer, Answer | null, string, string[]]>([
    [
      "wallets came meanwhile",
      no(409, "in_use"),
      null,
      "There are accounts here already",
      ["Open CloudBank"],
    ],
    [
      "the server has forgotten the file",
      no(409, "nothing_checked"),
      null,
      "Choose the file again",
      ["Choose the file again", "Back to the start"],
    ],
    [
      "the server died before it began",
      dead,
      ok({ outcome: "none" }),
      "Choose the file again",
      ["Choose the file again", "Back to the start"],
    ],
    [
      "the data did not open",
      done,
      ok({ outcome: "undone" }),
      "Your accounts did not come back",
      ["Choose another file", "Back to the start"],
    ],
  ])("%s", async (_, apply, then, says, want) => {
    server["POST /restore/apply"] = apply;
    if (then) server["GET /restore"] = then;
    open();
    pick();
    await title("Is this the right backup?");
    press("Restore these accounts");
    await title(says);
    expect(buttons()).toEqual(want);
    expect(replace).not.toHaveBeenCalled();
  });
});

describe("a backup that Google has brought", () => {
  let told: string[];
  let late: (answer: { status: number; said: string }) => void;
  const said = (status: number, body: unknown) => ({ status, said: JSON.stringify(body) });
  const code = (status: number, code: string) => said(status, { error: { code, message: code } });

  /** The app's side of the page. It gives these answers of its server, and then waits for late(). */
  function shell(brought: boolean, ...answers: { status: number; said: string }[]) {
    const hearing = new Set<(e: object) => void>();
    const tell = (what: object) => {
      for (const hear of [...hearing]) hear({ data: JSON.stringify(what) });
    };
    told = [];
    vi.stubGlobal("cloudbankApp", {
      postMessage: (m: string) => {
        const wish = JSON.parse(m) as { id: number; do: string; what?: string };
        told.push(wish.what ?? wish.do);
        if (wish.what === "state") tell({ backup: { brought } });
        if (wish.do !== "google") return;
        late = (answer) => act(() => tell({ id: wish.id, ...answer }));
        const answer = answers.shift();
        if (answer) setTimeout(() => late(answer));
      },
      addEventListener: (_: string, hear: (e: object) => void) => hearing.add(hear),
      removeEventListener: (_: string, hear: (e: object) => void) => hearing.delete(hear),
    });
  }
  const first = "Where do you want to keep your accounts?";

  it("is looked at, and restored only when the person says so", async () => {
    shell(true, said(200, backup));
    server["POST /restore/apply"] = done;
    server["GET /restore"] = ok({ outcome: "done" });
    open();
    await title("We found your backup");
    screen.getByText("Android put it back on this phone.");
    screen.getByText("Backup of December 24, 2026");
    screen.getByText(/^If you start from scratch, the file goes to Download.*tries again/);
    expect(screen.queryByText(/so you lose nothing/)).toBeNull();
    expect(buttons()).toEqual(["Restore these accounts", "Start from scratch"]);
    expect(told).toEqual(["state", "google"]);
    expect(asked).toEqual([]);
    press("Restore these accounts");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(told).not.toContain("aside"); // it stays until there is a new one
  });

  it("goes to the folder when the person starts from scratch, and is not offered again", async () => {
    shell(true, said(200, backup));
    open();
    await title("We found your backup");
    press("Start from scratch");
    await title(first);
    expect(told).toEqual(["state", "google", "aside"]);
    await waitFor(() => expect(asked).toEqual(["DELETE /restore"]));
    pick();
    await title("Is this the right backup?");
    expect(buttons()).toEqual(["Restore these accounts", "Choose another file"]);
  });

  it("is not offered again after Continue while it is on its way to the folder", async () => {
    shell(true, said(200, backup)); // the app says all along that it is there
    open();
    await title("We found your backup");
    press("Start from scratch");
    await title(first);
    cleanup(); // the page for somebody who is signed in is another one
    open();
    await title(first);
    expect(told.filter((what) => what === "google")).toHaveLength(1);
  });

  it("is forgotten by the server only after that has looked at it", async () => {
    shell(true);
    open();
    await title("Checking the file…");
    press("Start from scratch");
    await title(first);
    expect(asked).toEqual([]);
    late(said(200, backup));
    await waitFor(() => expect(asked).toEqual(["DELETE /restore"]));
    await title(first);
  });

  it("is not there on most phones", async () => {
    shell(false);
    open();
    await title(first);
    expect(told).toEqual(["state"]);
  });

  it("waits for a restore that was undone to be seen, and can be tried again", async () => {
    shell(true, said(200, backup));
    open("undone");
    await title("Your accounts did not come back");
    expect(buttons()).toEqual(["Try again", "Start from scratch"]);
    press("Try again");
    await title("We found your backup");
  });

  const [again, other, scratch] = ["Try again", "Choose another file", "Start from scratch"];
  it.each<[string, { status: number; said: string }, string, RegExp, string[]]>([
    ["a full phone", code(507, "disk_full"), "The phone is full", /then try again/, [again]],
    [
      "no answer",
      { status: 0, said: "" },
      "The check did not finish",
      /^Try again: the file/,
      [again],
    ],
    [
      "a newer one",
      code(422, "newer"),
      "Update CloudBank first",
      /it offers your accounts again/,
      ["Update CloudBank"],
    ],
    ["a damaged one", code(422, "damaged"), "This file cannot be used", /damaged/, [other]],
  ])("says what is wrong: %s", async (_, answer, says, body, want) => {
    shell(true, answer, said(200, backup));
    open();
    await title(says);
    screen.getByText(body);
    expect(buttons()).toEqual([...want, scratch]);
    if (want[0] !== again) return;
    press(again);
    await title("We found your backup");
  });
});

describe("a page that opens later", () => {
  it("goes on with a restore that still waits", async () => {
    server["GET /restore"] = ok({ outcome: "done" });
    open("waiting");
    await title("Putting your accounts back…");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
  });

  it("says that a restore was undone, until the person has seen it", async () => {
    open("undone");
    await title("Your accounts did not come back");
    press("Back to the start");
    await title("Where do you want to keep your accounts?");
    expect(asked).toEqual(["DELETE /restore"]);
  });
});

describe("the accounts that are back", () => {
  const show = (restore: Partial<AppRestore>, on?: boolean) => {
    const go = vi.fn();
    vi.stubGlobal("cloudbankApp", {
      postMessage: () => {},
      addEventListener: (_: string, hear: (e: object) => void) =>
        on === undefined || hear({ data: JSON.stringify({ backup: { on } }) }),
      removeEventListener: () => {},
    });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <RestoredPage restore={{ outcome: "done", retype: [], ...restore }} open={go} />
      </QueryClientProvider>,
    );
    return go;
  };

  it("are counted, up to the last day", async () => {
    const go = show({ restored: backup });
    await title("Your accounts are back");
    screen.getByText(
      "2 wallets and 1,241 transactions, up to December 24. Automatic backup is already on.",
    );
    expect(screen.queryByText(/its key/)).toBeNull();
    press("Open CloudBank");
    expect(go).toHaveBeenCalled();
  });

  it("need the AI key again, and say nothing that is not so", async () => {
    show({ restored: { ...backup, lastTransaction: null }, retype: ["ai"] }, false);
    await title("Your accounts are back");
    screen.getByText("2 wallets and 1,241 transactions.");
    screen.getByText(/^If you used AI, type its key again/);
  });

  // #1060: where the AI of a backup sends is not for the file to say.
  describe("with the AI on in the backup", () => {
    const restored = { ...backup, aiAddress: "api.example.com/v1" };
    const settings = {
      enabled: false,
      baseUrl: "https://api.example.com/v1",
      model: "m",
      hasKey: true,
    };
    const AI = "/api/v1/ai/settings";
    let sent: unknown[];
    const turnOn = async () => {
      const button = screen.getByRole("button", { name: "I recognise it, turn AI on" });
      await waitFor(() => expect(button).toHaveAttribute("aria-disabled", "false"));
      fireEvent.click(button);
    };
    beforeEach(() => {
      sent = [];
      server[`GET ${AI}`] = ok(settings);
      server[`PUT ${AI}`] = (init) => {
        sent.push(JSON.parse(init!.body as string));
        server[`GET ${AI}`] = ok({ ...settings, enabled: true });
        return server[`GET ${AI}`]();
      };
    });

    it("keep it off until the person knows the address", async () => {
      const go = show({ restored });
      await title("AI is off for now");
      screen.getByText("api.example.com/v1");
      expect(screen.queryByRole("link")).toBeNull();
      await turnOn();
      await waitFor(() => expect(document.activeElement).toHaveTextContent("AI is on"));
      screen.getByText("api.example.com/v1");
      expect(sent).toEqual([{ enabled: true, baseUrl: settings.baseUrl, model: settings.model }]);
      expect(buttons()).toEqual(["Open CloudBank"]);
      press("Open CloudBank");
      expect(go).toHaveBeenCalled();
    });

    it("leave it off for who goes on without saying so", async () => {
      show({ restored });
      await title("AI is off for now");
      press("Open CloudBank");
      expect(sent).toEqual([]);
    });

    it("say that it is on, when the page comes once more", async () => {
      server[`GET ${AI}`] = ok({ ...settings, enabled: true });
      show({ restored });
      await title("AI is on");
      expect(buttons()).toEqual(["Open CloudBank"]);
    });

    it("have no button while its key is missing", async () => {
      show({ restored, retype: ["ai"] });
      await title("AI is off for now");
      screen.getByText(/^If you used AI, type its key again/);
      expect(buttons()).toEqual(["Open CloudBank"]);
    });

    it.each([false, true])("do not say that it is on without any key (on: %s)", async (enabled) => {
      server[`GET ${AI}`] = ok({ ...settings, enabled, hasKey: false });
      show({ restored });
      await screen.findByText(/^If you used AI, type its key again/);
      await title("AI is off for now");
      expect(buttons()).toEqual(["Open CloudBank"]);
    });

    it("show the address at once, and take no yes before the settings are there", async () => {
      let answer = () => {};
      const late = new Promise<void>((resolve) => (answer = resolve));
      const good = server[`GET ${AI}`];
      server[`GET ${AI}`] = (async () => {
        await late;
        return good();
      }) as unknown as typeof good;
      show({ restored });
      screen.getByText("api.example.com/v1");
      const button = screen.getByRole("button", { name: "I recognise it, turn AI on" });
      expect(button).toHaveAttribute("aria-disabled", "true");
      press("I recognise it, turn AI on");
      answer();
      await waitFor(() => expect(button).toHaveAttribute("aria-disabled", "false"));
      expect(sent).toEqual([]);
      await turnOn();
      await title("AI is on");
    });

    it("say that it did not work when the AI has no model", async () => {
      server[`GET ${AI}`] = ok({ ...settings, model: "" });
      server[`PUT ${AI}`] = ok({ ...settings, model: "", enabled: true });
      show({ restored });
      await title("AI is off for now");
      await turnOn();
      await screen.findByRole("alert");
      await title("AI is off for now");
    });

    it("never say that it is on when nothing answers", async () => {
      show({ restored });
      await title("AI is off for now");
      server[`PUT ${AI}`] = server[`GET ${AI}`] = no(500, "internal");
      await turnOn();
      await screen.findByRole("alert");
      await title("AI is off for now");
      expect(screen.queryByText("AI is on")).toBeNull();
    });

    it.each(["GET", "PUT"])("say that turning it on did not work (%s)", async (method) => {
      const good = server[`${method} ${AI}`];
      server[`${method} ${AI}`] = no(500, "internal");
      show({ restored });
      await title("AI is off for now");
      await turnOn();
      expect(await screen.findByRole("alert")).toHaveTextContent(
        /^It did not work: AI is still off/,
      );
      await title("AI is off for now");
      server[`${method} ${AI}`] = good;
      await turnOn();
      await title("AI is on");
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });
});
