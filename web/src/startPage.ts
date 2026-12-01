import type { QueryClient } from "@tanstack/react-query";

import { meQuery, walletsQuery } from "./bootQueries";

// The code of the pages the app most often opens on, shared by App's
// React.lazy and the startup below.
export const loadDashboardPage = () => import("./pages/DashboardPage");
export const loadTransactionsPage = () => import("./pages/TransactionsPage");

/**
 * Starts the page the app opens on loading once the frame's own calls have
 * answered, instead of once the frame has drawn and the route rendered, so the
 * lazy page does not wait on its code (#849). On the register, its first data
 * too. Not sooner: begun with the main script, the page's code took the
 * browser's six connections to the server, and on a slow phone `wallets`
 * waited a second for one, and the first paint with it.
 */
export function startPage(path: string, qc: QueryClient): void {
  // A failure here is met again, and shown, when the route loads the page.
  const ignore = () => {};
  qc.query(meQuery)
    .then((user) => (user ? qc.query(walletsQuery) : null))
    .then((wallets) => {
      if (!wallets) return;
      if (path === "/") loadDashboardPage().catch(ignore);
      if (path === "/transactions") {
        loadTransactionsPage().catch(ignore);
        import("./pages/registerPaging").then((m) => m.prefetchRegister(qc)).catch(ignore);
      }
    })
    .catch(ignore);
}
