import {
  MutationCache,
  onlineManager,
  QueryCache,
  QueryClient,
  type Query,
} from "@tanstack/react-query";

import { AFTER_LOGIN } from "./afterLogin";
import { AI_SETTINGS_KEY } from "./api/ai";
import type { SetupStatus } from "./api/auth";
import { ApiError, forgetAnswers, onWalletWrite } from "./api/core";
import { errorsInApp } from "./errorText";

// Data the server changes without this tab's help: a transaction posted from
// another device, by a bank sync, a bank mail or a schedule, moves all of these.
// Each stays fresh by polling while its page is open (#712); the rest of the
// cache only refetches on mount, focus and reconnect.
const LIVE_ROOTS = new Set([
  "register",
  "accounts",
  "dashboard",
  "balance",
  "review",
  "bills",
  "schedules",
  "schedule-calendar",
  "budgetReport",
  "trend",
  "statistics",
  "cashflow",
  "uncleared",
  "mailMessages",
]);

// Polling pauses by itself while the tab is hidden (refetchIntervalInBackground
// is off), and coming back to the tab refetches at once, so this only bounds
// how stale a tab the reader is watching can get.
export const LIVE_REFETCH_MS = 30_000;

// What the app reads before anyone is signed in: kept when a session ends, so
// the sign-in page does not load them again behind a spinner.
const SIGNED_OUT_ROOTS = new Set(["me", "setup-status", "authConfig"]);

/**
 * CloudBank answered that this browser has no session any more: it expired, or
 * it was signed out elsewhere (#804). Every page used to go on showing what its
 * failed queries left, an empty register and "0,00 €" spent, with nothing to
 * say why. Go back to sign-in instead, and to this page after it
 * (afterLogin.ts). The cached data goes too, since the next person to sign in
 * here may be someone else.
 *
 * A wrong password is a 401 too, with another code; a 401 with no code comes
 * from a sign-in proxy and reloads through it (core.ts).
 */
export function sessionLost(qc: QueryClient, err: unknown) {
  if (!(err instanceof ApiError) || err.status !== 401 || err.code !== "unauthorized") return;
  // Already signed out, or never signed in: the sign-in page is showing.
  if (qc.getQueryData(["me"]) == null) return;
  // A way back already asked for (signing in again to add a passkey) wins.
  if (!sessionStorage.getItem(AFTER_LOGIN)) {
    sessionStorage.setItem(
      AFTER_LOGIN,
      JSON.stringify({ path: location.pathname + location.search, at: Date.now() }),
    );
  }
  signedOut(qc);
}

/**
 * Drops what the signed-in reader's queries hold, so whoever signs in next on
 * this browser never sees it, not even while their own loads (#835: the wallet
 * list stays fresh for a few seconds).
 */
export function signedOut(qc: QueryClient) {
  forgetAnswers();
  qc.removeQueries({ predicate: (q) => !SIGNED_OUT_ROOTS.has(String(q.queryKey[0])) });
  qc.setQueryData(["me"], null);
}

/**
 * A query that fails before it has any data shows its page's error (#804),
 * instead of what the page draws from nothing: a zero total, an empty register.
 * Only a failure counts: a 4xx answers the request (a feature turned off, a
 * list for admins only) and its component deals with it, and a 401 signs out.
 * A 502 is CloudBank saying a service it calls (a mailbox, a bank, GitHub) did
 * not answer, which the component shows as that service's state. A failed
 * refetch keeps the data already on screen. Queries in the shell, and those
 * that show their own error, opt out with `throwOnError: false`.
 */
export function failsThePage(err: unknown, query: Query): boolean {
  if (query.state.data !== undefined) return false;
  return !(err instanceof ApiError) || (err.status >= 500 && err.status !== 502);
}

/** Refused: that occurrence of the schedule was posted or skipped already. */
export const isOccurrenceMoved = (err: unknown) =>
  err instanceof ApiError && err.code === "occurrence_moved";

/**
 * The Android app (#1012): its server is on the phone, so the browser going
 * offline parts nothing and no read or write waits for the network to come back.
 */
function neverPauseInApp(qc: QueryClient) {
  const stop = qc.getQueryCache().subscribe(({ query }) => {
    if (query.queryKey[0] !== "setup-status") return;
    if (!(query.state.data as SetupStatus | undefined)?.app) return;
    stop();
    onlineManager.setEventListener(() => undefined);
    onlineManager.setOnline(true);
    errorsInApp();
  });
}

export const makeQueryClient = () => {
  const walletChanged = () =>
    void qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[1] === "number" });
  const qc: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError: (err) => sessionLost(qc, err) }),
    mutationCache: new MutationCache({
      onError: (err) => {
        sessionLost(qc, err);
        if (isOccurrenceMoved(err)) walletChanged();
      },
    }),
    defaultOptions: {
      queries: {
        // No session is not a hiccup: asking again only delays the sign-in.
        retry: (failures, err) => failures < 1 && !(err instanceof ApiError && err.status === 401),
        throwOnError: failsThePage,
        // An answer under 30 s old is not asked for again when the next
        // component mounts with it: moving between pages reuses what the last
        // one fetched, the sidebar and the page share one call, and what the app
        // fetched at startup is used, not fetched twice (#849, #831). Live data
        // is polled every 30 s anyway, so it is never older than that; polling
        // and invalidation after a save do not look at it.
        staleTime: LIVE_REFETCH_MS,
        // Coming back to the tab still refetches live data at once, however
        // fresh it is: a change made elsewhere shows when the reader looks.
        refetchOnWindowFocus: (query) =>
          LIVE_ROOTS.has(String(query.queryKey[0])) ? "always" : true,
        refetchOnReconnect: true,
        refetchInterval: (query) =>
          LIVE_ROOTS.has(String(query.queryKey[0])) ? LIVE_REFETCH_MS : false,
      },
    },
  });
  // The demo build has no AI: its settings answer 404, and every page that
  // reads them asked, and asked again (#837). None asks there.
  qc.setQueryDefaults(AI_SETTINGS_KEY, { enabled: !__DEMO__ });
  // Any write to a wallet can move much of what it shows (a transaction moves
  // the payees' and categories' totals, a category deleted moves the payees'
  // defaults), and a page opened next reuses an answer up to 30 s old: mark
  // every wallet query ([root, walletId, ...]) stale. Those on screen ask again,
  // and an unchanged one answers 304 (#830); the rest wait until they are
  // shown. A user's own settings (saved at every load) are not a wallet write.
  onWalletWrite(walletChanged);
  neverPauseInApp(qc);
  return qc;
};
