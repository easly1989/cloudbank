import { queryOptions, useQuery, type QueryClient } from "@tanstack/react-query";

import { AI_SETTINGS_KEY, type AISettings } from "./api/ai";
import {
  ApiError,
  getMe,
  getSetupStatus,
  listWallets,
  type SetupStatus,
  type User,
  type Wallet,
} from "./api/client";
import { api } from "./api/core";
import { NOTIFICATION_SETTINGS_KEY, type NotificationSettings } from "./api/notifications";

// What the app frame reads before it draws anything: whether setup is done,
// who is signed in, and their wallets. App, AuthProvider and WalletProvider
// read them with these options; main.tsx starts them before the language file
// has arrived, so the first render does not wait for them in turn (#835).

export const setupStatusQuery = queryOptions({
  queryKey: ["setup-status"],
  queryFn: getSetupStatus,
  retry: false,
  staleTime: 30_000,
});

/**
 * Whether the server is the one inside the Android app (#1012). It only reads
 * what the frame has already asked: a server never changes under an open page.
 */
export function useInApp(): boolean {
  const status = useQuery({ ...setupStatusQuery, enabled: false, throwOnError: false });
  return status.data?.app === true;
}

// Who is signed in, or null when nobody is.
async function fetchMe(): Promise<User | null> {
  try {
    return await getMe();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}

export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: fetchMe,
  retry: false,
  staleTime: 30_000,
});

// Fresh for a moment, so the wallet list the boot fetched is not asked for again
// when WalletProvider mounts. Every change to it invalidates it.
export const walletsQuery = queryOptions({
  queryKey: ["wallets"],
  queryFn: listWallets,
  staleTime: 5_000,
});

const WALLET_KEY = "cb.currentWalletId";

/** The wallet chosen last on this browser, if any (WalletProvider keeps it). */
export function storedWalletId(): number | null {
  const stored = localStorage.getItem(WALLET_KEY);
  return stored ? Number(stored) : null;
}

export function storeWalletId(id: number): void {
  localStorage.setItem(WALLET_KEY, String(id));
}

/** The current wallet: the one chosen, or the first when it is gone or none was. */
export const currentWalletOf = (wallets: Wallet[], id: number | null): Wallet | null =>
  wallets.find((w) => w.id === id) ?? wallets[0] ?? null;

/** GET /bootstrap: the frame's first calls in one (#836). */
export interface Bootstrap {
  setupStatus: SetupStatus | null;
  version: { version: string } | null;
  me: User | null;
  wallets: Wallet[] | null;
  aiSettings: AISettings | null;
  notificationSettings: NotificationSettings | null;
}

/**
 * Starts the frame's queries with one call (#836): setup status, the user, the
 * wallets and the user's settings come back together, so the first wallet query
 * waits for one round trip, not two. Each query keeps its own key and its own
 * call for every later fetch; if this call fails, each asks its own endpoint.
 */
export function startBootQueries(qc: QueryClient): void {
  const ignore = () => {};
  const boot = api.get<Bootstrap>("/api/v1/bootstrap").catch(() => null);
  // Registered first, so the user's parts are in the cache before "me" resolves
  // and the frame draws: what it mounts then finds them fresh.
  void boot.then((b) => {
    if (!b) {
      void qc
        .ensureQueryData(meQuery)
        .then((user) => (user ? qc.query(walletsQuery) : undefined))
        .catch(ignore);
      return;
    }
    if (b.version) qc.setQueryData(["version"], b.version);
    if (!b.me) return;
    if (b.wallets) qc.setQueryData(walletsQuery.queryKey, b.wallets);
    if (b.aiSettings) qc.setQueryData(AI_SETTINGS_KEY, b.aiSettings);
    if (b.notificationSettings) qc.setQueryData(NOTIFICATION_SETTINGS_KEY, b.notificationSettings);
  });
  // The boot answer serves the first fetch only: a later fetch of these keys,
  // with or without an observer, asks the endpoint itself.
  let setupFromBoot = true;
  let meFromBoot = true;
  qc.query({
    ...setupStatusQuery,
    queryFn: async () => {
      const b = setupFromBoot ? await boot : null;
      setupFromBoot = false;
      return b?.setupStatus ?? getSetupStatus();
    },
  }).catch(ignore);
  qc.query({
    ...meQuery,
    queryFn: async () => {
      const b = meFromBoot ? await boot : null;
      meFromBoot = false;
      return b ? b.me : fetchMe();
    },
  }).catch(ignore);
}
