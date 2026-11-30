import { useQuery } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { type Wallet } from "../api/client";
import { currentWalletOf, storeWalletId, storedWalletId, walletsQuery } from "../bootQueries";

interface WalletContextValue {
  wallets: Wallet[];
  currentWallet: Wallet | null;
  setCurrentWalletId: (id: number) => void;
  isLoading: boolean;
}

const WalletContext = createContext<WalletContextValue | undefined>(undefined);

export function WalletProvider({ children }: { children: ReactNode }) {
  const query = useQuery(walletsQuery);
  const wallets = query.data ?? [];

  const [currentId, setCurrentId] = useState<number | null>(storedWalletId);

  // Resolve the current wallet, falling back to the first one.
  const currentWallet = currentWalletOf(wallets, currentId);

  // Adopt the resolved wallet — first load, or the stored id naming a wallet
  // that is gone — during render, so nothing downstream sees the stale id.
  if (currentWallet && currentWallet.id !== currentId) setCurrentId(currentWallet.id);

  // Remembering it is a write to the outside, and stays in an effect.
  useEffect(() => {
    if (currentId != null) storeWalletId(currentId);
  }, [currentId]);

  const setCurrentWalletId = (id: number) => setCurrentId(id);

  const value: WalletContextValue = {
    wallets,
    currentWallet,
    setCurrentWalletId,
    isLoading: query.isLoading,
  };

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useWallet(): WalletContextValue {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error("useWallet must be used within a WalletProvider");
  return ctx;
}
