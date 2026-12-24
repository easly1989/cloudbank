import { CHECK_EVERY_MS, reloadOnStaleChunk, startAppUpdate, TAKEOVER_MS } from "./appUpdate";

const OPENED = "https://cash.example/transactions?new=1";

// A window with just what the code touches: timers, visibility, reload, and
// the shell the server would send now.
function fakeWindow() {
  const target = new EventTarget();
  const doc = new EventTarget() as Document & { visibilityState: string };
  const store = new Map<string, string>();
  const server = { entry: "/assets/index-old.js" };
  const navigation = { name: OPENED };
  Object.assign(doc, {
    visibilityState: "visible",
    readyState: "complete",
    querySelector: () => ({ getAttribute: () => "/assets/index-old.js" }),
  });
  const win = {
    addEventListener: target.addEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    document: doc,
    performance: { getEntriesByType: () => [navigation] },
    location: { href: OPENED, reload: vi.fn(), replace: vi.fn() },
    history: { replaceState: vi.fn() },
    fetch: vi.fn(async () => new Response(`<script type="module" src="${server.entry}">`)),
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: number) => clearTimeout(id),
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    },
  };
  type Fake = Window & {
    location: { reload: ReturnType<typeof vi.fn>; replace: ReturnType<typeof vi.fn> };
  };
  return Object.assign(win as unknown as Fake, { server, navigation });
}

type Worker = EventTarget & { state: string; postMessage: ReturnType<typeof vi.fn> };

// A registration whose workers the test moves from state to state.
function fakeRegistration() {
  const reg = Object.assign(new EventTarget(), {
    active: {} as object | null,
    installing: null as Worker | null,
    waiting: null as Worker | null,
    update: vi.fn(async () => {}),
  });
  return Object.assign(reg, {
    download() {
      const worker: Worker = Object.assign(new EventTarget(), {
        state: "installing",
        postMessage: vi.fn(),
      });
      reg.installing = worker;
      reg.dispatchEvent(new Event("updatefound"));
      return (state: "installed" | "redundant") => {
        worker.state = state;
        reg.installing = null;
        if (state === "installed") reg.waiting = worker;
        worker.dispatchEvent(new Event("statechange"));
        return worker;
      };
    },
  });
}

async function setup(prepare?: (f: ReturnType<typeof fakes>) => void) {
  const f = fakes();
  prepare?.(f);
  const update = startAppUpdate(f.win);
  const seen = vi.fn();
  update.subscribe(seen);
  await vi.advanceTimersByTimeAsync(0);
  return { ...f, update, seen };
}

function fakes() {
  const win = fakeWindow();
  const reg = fakeRegistration();
  const sw = Object.assign(new EventTarget(), { controller: {}, register: vi.fn(async () => reg) });
  Object.assign(win, { navigator: { serviceWorker: sw } });
  const comeBack = async () => {
    win.document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
  };
  return { win, reg, sw, comeBack };
}

describe("startAppUpdate", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("shows the notice only once a new build is waiting", async () => {
    const { reg, update, seen, win } = await setup();
    const move = reg.download();
    expect(update.visible()).toBe(false);
    move("installed");
    expect(update.visible()).toBe(true);
    expect(seen).toHaveBeenCalled();
    expect(win.location.reload).not.toHaveBeenCalled();
  });

  it("notices the download that succeeds after one that broke off", async () => {
    const { reg, update } = await setup();
    reg.download()("redundant");
    await vi.advanceTimersByTimeAsync(0);
    expect(update.visible()).toBe(false);
    reg.download()("installed");
    expect(update.visible()).toBe(true);
  });

  it("asks the server every hour and when the app comes back", async () => {
    const { reg, comeBack } = await setup();
    expect(reg.update).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS);
    expect(reg.update).toHaveBeenCalledTimes(2);
    await comeBack();
    expect(reg.update).toHaveBeenCalledTimes(3);
  });

  it("brings a notice put off back at the next check", async () => {
    const { reg, update, comeBack } = await setup();
    reg.download()("installed");
    update.later();
    expect(update.visible()).toBe(false);
    await comeBack();
    expect(update.visible()).toBe(true);
  });

  it("switches only when chosen, and reloads the tab that chose", async () => {
    const { win, reg, sw, update } = await setup();
    const worker = reg.download()("installed");
    expect(worker.postMessage).not.toHaveBeenCalled();
    update.update();
    expect(worker.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    sw.dispatchEvent(new Event("controllerchange"));
    expect(win.location.reload).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(TAKEOVER_MS);
    expect(win.location.replace).not.toHaveBeenCalled();
  });

  it("goes round a worker that does not answer", async () => {
    const { win, reg, update } = await setup();
    reg.download()("installed");
    update.update();
    await vi.advanceTimersByTimeAsync(TAKEOVER_MS);
    expect(win.location.replace.mock.calls[0][0]).toContain(`${OPENED}&reauth=`);
  });

  it("keeps the page and the notice when Update finds no server", async () => {
    const { win, reg, sw, update } = await setup();
    reg.download()("installed");
    vi.mocked(win.fetch).mockRejectedValueOnce(new TypeError("offline"));
    update.update();
    await vi.advanceTimersByTimeAsync(TAKEOVER_MS);
    vi.mocked(win.fetch).mockResolvedValueOnce(new Response("", { status: 502 }));
    update.update();
    await vi.advanceTimersByTimeAsync(TAKEOVER_MS);
    // The worker answers long after: something may be typed by now.
    sw.dispatchEvent(new Event("controllerchange"));
    expect(win.location.replace).not.toHaveBeenCalled();
    expect(win.location.reload).not.toHaveBeenCalled();
    expect(update.visible()).toBe(true);
  });

  it("does nothing more once Later follows an Update that was slow", async () => {
    // Put off before the worker's three seconds are over, or while the server is asked.
    for (const after of [1000, TAKEOVER_MS]) {
      const { win, reg, sw, update } = await setup();
      reg.download()("installed");
      let answer: (res: Response) => void = () => {};
      vi.mocked(win.fetch).mockReturnValueOnce(new Promise((done) => (answer = done)));
      update.update();
      await vi.advanceTimersByTimeAsync(after);
      update.later();
      answer(new Response(""));
      await vi.advanceTimersByTimeAsync(TAKEOVER_MS);
      sw.dispatchEvent(new Event("controllerchange"));
      expect(win.location.replace).not.toHaveBeenCalled();
      expect(win.location.reload).not.toHaveBeenCalled();
    }
  });

  it("offers the first update to a page opened before there was a worker", async () => {
    const f = fakes();
    Object.assign(f.sw, { controller: null });
    f.reg.active = null;
    const update = startAppUpdate(f.win);
    await vi.advanceTimersByTimeAsync(0);
    f.reg.download()("installed");
    expect(update.visible()).toBe(false);
    f.reg.active = f.reg.waiting;
    f.reg.waiting = null;
    f.reg.download()("installed");
    expect(update.visible()).toBe(true);
  });

  it("never reloads a tab whose person did not choose", async () => {
    const { win, sw, update } = await setup();
    // Another tab chose Update: the new worker takes this page over too.
    sw.dispatchEvent(new Event("controllerchange"));
    expect(win.location.reload).not.toHaveBeenCalled();
    expect(update.visible()).toBe(true);
    // Here, Update is now only a reload.
    update.update();
    expect(win.location.reload).toHaveBeenCalledTimes(1);
  });

  it("moves an app that is just opening to the build already waiting", async () => {
    const { win, reg, sw } = await setup((f) => f.reg.download()("installed"));
    expect(reg.waiting?.postMessage).toHaveBeenCalledTimes(1);
    win.location.href = "https://cash.example/transactions";
    sw.dispatchEvent(new Event("controllerchange"));
    // At the address it was opened with, which the page may have cleaned up.
    expect(win.history.replaceState).toHaveBeenCalledWith(null, "", OPENED);
    expect(win.location.reload).toHaveBeenCalledTimes(1);
  });

  it("calls its own switch off when someone starts using the app", async () => {
    const { win, sw, update } = await setup((f) => f.reg.download()("installed"));
    win.dispatchEvent(new Event("pointerdown"));
    sw.dispatchEvent(new Event("controllerchange"));
    await vi.advanceTimersByTimeAsync(TAKEOVER_MS);
    expect(win.location.replace).not.toHaveBeenCalled();
    expect(win.location.reload).not.toHaveBeenCalled();
    expect(update.visible()).toBe(true);
    update.update();
    expect(win.location.reload).toHaveBeenCalledTimes(1);
  });

  it("offers the build when its worker is too slow to switch at opening", async () => {
    const { win, sw, update } = await setup((f) => f.reg.download()("installed"));
    await vi.advanceTimersByTimeAsync(TAKEOVER_MS);
    sw.dispatchEvent(new Event("controllerchange"));
    expect(win.location.replace).not.toHaveBeenCalled();
    expect(win.location.reload).not.toHaveBeenCalled();
    expect(update.visible()).toBe(true);
  });

  it("says nothing on a page that already runs the build of the new worker", async () => {
    for (const when of ["before", "while opening", "after"]) {
      const f = fakes();
      f.win.navigation.name = `${OPENED}&reauth=1`;
      let move: ReturnType<typeof f.reg.download> | undefined;
      if (when === "before") f.reg.download()("installed");
      else
        f.reg.update.mockImplementationOnce(async () => {
          move = f.reg.download();
          if (when === "while opening") move("installed");
        });
      const update = startAppUpdate(f.win);
      await vi.advanceTimersByTimeAsync(0);
      if (when === "after") {
        // The browser may tell of the download only now.
        f.reg.dispatchEvent(new Event("updatefound"));
        move?.("installed");
      }
      expect(f.reg.waiting?.postMessage).toHaveBeenCalledTimes(1);
      await f.comeBack();
      f.sw.dispatchEvent(new Event("controllerchange"));
      expect(update.visible()).toBe(false);
      expect(f.win.location.reload).not.toHaveBeenCalled();
      // The build after that one is news again.
      f.reg.waiting = null;
      f.reg.download()("installed");
      expect(update.visible()).toBe(true);
    }
  });

  it("does not reopen the bank's one-time address by itself", async () => {
    const { reg, update } = await setup((f) => {
      f.win.location.href = "https://cash.example/bank-sync/callback?code=a&state=b";
      f.reg.download()("installed");
    });
    expect(reg.waiting?.postMessage).not.toHaveBeenCalled();
    expect(update.visible()).toBe(true);
  });

  it("offers the build instead once the app has been touched", async () => {
    const f = fakes();
    f.reg.download()("installed");
    const update = startAppUpdate(f.win);
    f.win.dispatchEvent(new Event("pointerdown"));
    await vi.advanceTimersByTimeAsync(0);
    expect(f.reg.waiting?.postMessage).not.toHaveBeenCalled();
    expect(update.visible()).toBe(true);
  });

  it("offers the server's build when the worker cannot update", async () => {
    const { win, update } = await setup((f) => {
      f.win.server.entry = "/assets/index-new.js";
      f.reg.update.mockRejectedValue(new Error("no"));
    });
    expect(win.location.replace).not.toHaveBeenCalled();
    expect(update.visible()).toBe(true);
    update.update();
    await vi.advanceTimersByTimeAsync(0);
    expect(win.location.replace).toHaveBeenCalledTimes(1);
  });

  it("stays quiet when the server cannot be asked", async () => {
    const { win, update, comeBack } = await setup((f) => {
      f.reg.update.mockRejectedValue(new Error("offline"));
      vi.mocked(f.win.fetch).mockRejectedValue(new TypeError("offline"));
    });
    await comeBack();
    expect(update.visible()).toBe(false);
    expect(win.location.replace).not.toHaveBeenCalled();
  });
});

describe("reloadOnStaleChunk", () => {
  it("reloads once, then lets a second failure reach the error page", () => {
    const win = fakeWindow();
    let now = 1_000_000;
    reloadOnStaleChunk(win, () => now);

    const first = new Event("vite:preloadError", { cancelable: true });
    win.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    expect(win.location.reload).toHaveBeenCalledTimes(1);

    now += 2_000;
    const second = new Event("vite:preloadError", { cancelable: true });
    win.dispatchEvent(second);
    expect(second.defaultPrevented).toBe(false);
    expect(win.location.reload).toHaveBeenCalledTimes(1);

    // Much later it is a new build again, not a loop.
    now += 60_000;
    win.dispatchEvent(new Event("vite:preloadError", { cancelable: true }));
    expect(win.location.reload).toHaveBeenCalledTimes(2);
  });
});
