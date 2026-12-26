import { useMediaQuery } from "@mantine/hooks";
import { useQuery } from "@tanstack/react-query";

import { listPhones } from "../../api/client";
import { useAuth, useAuthConfig } from "../../auth/AuthProvider";
import { useInApp } from "../../bootQueries";
import { SIDEBAR_ACCOUNTS_MAX } from "../../components/sidebarAccounts";
import { useWallet } from "../../wallet/WalletProvider";
import type { RowContext } from "./sections";

/** The reader's linked phones (#980). */
export function usePhones() {
  const app = useInApp();
  return useQuery({
    queryKey: ["phones"],
    queryFn: listPhones,
    enabled: !__DEMO__ && !app,
    // Settings' own frame reads it, outside any page boundary.
    throwOnError: false,
  });
}

/** Who is reading, for the rows and sections only some people have. */
export function useRowContext(): RowContext {
  const { user } = useAuth();
  const config = useAuthConfig().data;
  const { currentWallet } = useWallet();
  const phones = usePhones();
  const phone = useMediaQuery("(max-width: 47.99em)", false, { getInitialValueInEffect: false });
  return {
    isAdmin: !!user?.isAdmin,
    demo: __DEMO__,
    app: useInApp(),
    ssoOnly: config?.passwordLogin === false,
    passkeys: !!config?.passkeys,
    phones: phones.data ? phones.data.length > 0 : phones.isError,
    isOwner: currentWallet?.role === "owner",
    phone,
  };
}

/** Values the rows' descriptions may name. */
export const HINT_VALUES = { max: SIDEBAR_ACCOUNTS_MAX };
