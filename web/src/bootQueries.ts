import { queryOptions, type QueryClient } from "@tanstack/react-query";

import { ApiError, getMe, getSetupStatus, listWallets, type User, type Wallet } from "./api/client";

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

export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: async (): Promise<User | null> => {
    try {
      return await getMe();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return null;
      throw err;
    }
  },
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

/** Starts the frame's queries; wallets only once someone is signed in. */
export function startBootQueries(qc: QueryClient): void {
  const ignore = () => {};
  qc.query(setupStatusQuery).catch(ignore);
  qc.query(meQuery)
    .then((user) => (user ? qc.query(walletsQuery) : undefined))
    .catch(ignore);
}
