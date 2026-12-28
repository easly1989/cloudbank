import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { downloadFile } from "./api/core";
import { openInPhone, saveFile } from "./saveFile";

const fetched = vi.fn<typeof fetch>(async () => new Response("a,b"));

beforeEach(() => {
  fetched.mockClear();
  vi.stubGlobal("fetch", fetched);
});
afterEach(() => vi.unstubAllGlobals());

describe("in a browser", () => {
  const clicked: string[] = [];
  const blobs: Blob[] = [];

  beforeEach(() => {
    clicked.length = blobs.length = 0;
    URL.createObjectURL = (b: Blob) => `blob:${blobs.push(b)}`;
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(`${this.href} as ${this.download}`);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("fetches a server's file and gives it to the browser", async () => {
    expect(await downloadFile("/api/v1/x", "x.csv")).toBe(true);
    expect(fetched.mock.calls[0][0]).toBe("/api/v1/x");
    expect(clicked).toEqual(["blob:1 as x.csv"]);
    expect(blobs[0].size).toBe(3);
  });

  it("gives it what the page made", async () => {
    await saveFile(new Blob(["1"]), "a.txt");
    await saveFile("data:image/png;base64,AAEC", "chart.png");
    expect(clicked).toEqual(["blob:1 as a.txt", "data:image/png;base64,AAEC as chart.png"]);
  });

  it("leaves a link to the browser", () => expect(openInPhone("/api/v1/x", "x")).toBe(false));
});

describe("in the Android app", () => {
  let sent: Record<string, unknown>[];
  let hearing: Set<(e: MessageEvent<string>) => void>;
  const answer = (id: unknown, saved: boolean) => {
    const e = { data: JSON.stringify({ id, saved }) } as MessageEvent<string>;
    for (const hear of [...hearing]) hear(e);
  };

  beforeEach(() => {
    sent = [];
    hearing = new Set();
    vi.stubGlobal("cloudbankApp", {
      postMessage: (m: string) => sent.push(JSON.parse(m)),
      addEventListener: (_: string, hear: (e: MessageEvent<string>) => void) => hearing.add(hear),
      removeEventListener: (_: string, hear: (e: MessageEvent<string>) => void) =>
        hearing.delete(hear),
    });
  });

  it("lets the shell fetch a server's file, and tells whether it was saved", async () => {
    const [first, second] = [downloadFile("/api/v1/x", "x.csv"), downloadFile("/api/v1/y", "y")];
    expect(sent).toMatchObject([
      { do: "save", path: "/api/v1/x", name: "x.csv" },
      { do: "save", path: "/api/v1/y", name: "y" },
    ]);
    answer(sent[1].id, false);
    answer(sent[0].id, true);
    expect([await first, await second]).toEqual([true, false]);
    expect(fetched).not.toHaveBeenCalled();
    expect(hearing.size).toBe(0);
  });

  it("sends the shell what the page made", async () => {
    const files = [
      saveFile(new Blob(["è"], { type: "text/plain;charset=utf-8" }), "a.txt"),
      saveFile("data:image/png;base64,AAEC", "chart.png"),
    ];
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map((s) => `${s.name} ${s.data}`).sort()).toEqual(["a.txt w6g=", "chart.png AAEC"]);
    for (const s of sent) answer(s.id, true);
    expect(await Promise.all(files)).toEqual([true, true]);
  });

  it("opens a file in one of the phone's apps", () => {
    expect(openInPhone("/api/v1/x", "x.pdf")).toBe(true);
    expect(sent).toEqual([{ do: "open", path: "/api/v1/x", name: "x.pdf" }]);
  });
});
