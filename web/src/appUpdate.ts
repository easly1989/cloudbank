import { REAUTH_PARAM } from "./api/core";

/** How often an open app asks the server whether a new build is out. */
export const CHECK_EVERY_MS = 60 * 60 * 1000;
/** How long a new worker may take to answer before the page goes round it. */
export const TAKEOVER_MS = 3_000;

const SWITCHED_AT = "cb-update-switched";

export type AppUpdate = {
  subscribe: (listener: () => void) => () => void;
  /** A new build is ready and the person has not put it off. */
  visible: () => boolean;
  /** Switch to the new build: the page reloads. */
  update: () => void;
  /** Hide the notice until the next check. */
  later: () => void;
};

/**
 * Whether the server has another build than this page. It asks for the shell
 * past the service worker, so it holds when the worker itself cannot update.
 * Anything but a clear answer (offline, a sign-in proxy's page) is a no.
 */
async function outdated(win: Window): Promise<boolean> {
  const entry = /\/assets\/index-[\w-]+\.js/;
  const here = win.document.querySelector('script[type="module"][src*="/assets/index-"]');
  const mine = entry.exec(here?.getAttribute("src") ?? "")?.[0];
  if (!mine) return false;
  try {
    const res = await win.fetch(`/?${REAUTH_PARAM}=1`, { cache: "no-store" });
    const theirs = res.ok ? entry.exec(await res.text())?.[0] : undefined;
    return !!theirs && theirs !== mine;
  } catch {
    return false;
  }
}

/**
 * Watches for a new build of the app and says so, instead of swapping it in
 * under an open page (#578). The new service worker waits until the person
 * chooses Update; nothing typed is lost.
 *
 * An app that is just opening, and that nobody has touched yet, has nothing to
 * lose: it moves to the new build by itself (#972).
 *
 * An installed app on a phone stays in memory for days, so the check runs
 * every hour and whenever the app comes back to the foreground, not only when
 * a page is loaded by address. It reads the registration itself: a download
 * that breaks off is tried again at the next check, and the one that succeeds
 * must be noticed too.
 */
export function startAppUpdate(win: Window = window): AppUpdate {
  const sw = win.navigator.serviceWorker;
  const listeners = new Set<() => void>();
  // The address as opened: the page may drop shared text or a shortcut from it.
  const openedAt = win.location.href;
  let ready = false;
  let putOff = false;
  // Another tab chose Update first: the new build already runs this page's
  // service worker, and only a reload is left to do here.
  let activated = false;
  // Where this tab goes once the new worker is in charge; set when it chose.
  let target: string | undefined;
  let takeover: number | undefined;
  let touched = false;
  // The switch under way is the app's own, at opening, and not the person's.
  let byItself = false;
  let registration: ServiceWorkerRegistration | undefined;

  const emit = () => listeners.forEach((l) => l());
  const show = () => {
    ready = true;
    emit();
  };

  const reload = (href: string) => {
    if (href !== win.location.href) win.history.replaceState(null, "", href);
    win.location.reload();
  };
  /** Open the new build from the network, past the old worker's cache. */
  const goRound = (href: string) => {
    const url = new URL(href);
    url.searchParams.set(REAUTH_PARAM, String(Date.now()));
    win.location.replace(url.toString());
  };
  /** Someone started using the app while it was switching by itself. */
  const calledOff = () => {
    if (!byItself || !touched) return false;
    target = undefined;
    byItself = false;
    show();
    return true;
  };
  const switchTo = (href: string) => {
    const waiting = registration?.waiting;
    if (!waiting) return goRound(href);
    target = href;
    waiting.postMessage({ type: "SKIP_WAITING" });
    takeover = win.setTimeout(() => {
      if (!calledOff()) goRound(href);
    }, TAKEOVER_MS);
  };

  /** At opening only: untouched, and not already tried a moment ago. */
  const maySwitch = () => {
    if (touched) return false;
    try {
      const last = Number(win.sessionStorage.getItem(SWITCHED_AT) ?? 0);
      if (Date.now() - last < 60_000) return false;
      win.sessionStorage.setItem(SWITCHED_AT, String(Date.now()));
      return true;
    } catch {
      // Without storage there is no guard against a loop: offer it instead.
      return false;
    }
  };

  /** Ask the server; true when this page is behind it. */
  const look = async (reg: ServiceWorkerRegistration) => {
    if (!reg.waiting) {
      await reg.update().catch(() => {
        // Offline, or the server is restarting: the next check tries again.
      });
    }
    if (reg.waiting) return true;
    // Being downloaded: `follow` speaks when it is done, or when it fails.
    return !reg.installing && (await outdated(win));
  };
  const follow = (reg: ServiceWorkerRegistration) => {
    const worker = reg.installing;
    worker?.addEventListener("statechange", () => {
      if (worker.state === "installed") show();
      if (worker.state === "redundant" && !reg.waiting && !reg.installing)
        void outdated(win).then((yes) => yes && show());
    });
  };

  const check = async () => {
    // A notice put off comes back at the next check, still waiting.
    if (putOff) {
      putOff = false;
      emit();
    }
    if (registration && (await look(registration))) show();
  };

  const start = async () => {
    // The first visit comes from the network, and its worker is no update.
    const controlled = !!sw.controller;
    if (win.document.readyState !== "complete")
      await new Promise((done) => win.addEventListener("load", done, { once: true }));
    const reg = await sw.register("/sw.js");
    registration = reg;
    if (controlled) {
      follow(reg);
      reg.addEventListener("updatefound", () => follow(reg));
      if (await look(reg)) {
        byItself = maySwitch();
        if (byItself) switchTo(openedAt);
        else show();
      }
    }
    win.setInterval(() => void check(), CHECK_EVERY_MS);
    win.document.addEventListener("visibilitychange", () => {
      if (win.document.visibilityState === "visible") void check();
    });
  };

  for (const type of ["pointerdown", "keydown", "input"])
    win.addEventListener(type, () => (touched = true), { capture: true, once: true });
  sw.addEventListener("controllerchange", () => {
    if (target && !calledOff()) {
      win.clearTimeout(takeover);
      reload(target);
      return;
    }
    // Not this tab's choice: keep what is on screen and leave the notice up.
    activated = true;
    show();
  });
  void start().catch(() => {
    // No worker here (the server has none, or the browser refuses it): the app
    // runs from the network and is always the current build.
  });

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    visible: () => ready && !putOff,
    update() {
      byItself = false;
      if (activated) win.location.reload();
      else switchTo(win.location.href);
    },
    later() {
      putOff = true;
      emit();
    },
  };
}

const RELOADED_AT = "cb-stale-chunk-reload";

/**
 * When a page's code cannot be loaded because a new build replaced it, reload
 * once onto the new build instead of showing the error (#578). The page never
 * opened, so there is no work on it to lose. A second failure within a few
 * seconds is a real one and reaches the error page, never a reload loop.
 */
export function reloadOnStaleChunk(win: Window = window, now = () => Date.now()) {
  win.addEventListener("vite:preloadError", (event) => {
    try {
      const last = Number(win.sessionStorage.getItem(RELOADED_AT) ?? 0);
      if (now() - last < 10_000) return;
      win.sessionStorage.setItem(RELOADED_AT, String(now()));
    } catch {
      // Without storage there is no guard against a loop: show the error.
      return;
    }
    event.preventDefault();
    win.location.reload();
  });
}
