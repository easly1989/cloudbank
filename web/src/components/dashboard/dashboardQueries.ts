import { queryOptions } from "@tanstack/react-query";

import { type DashboardGroupBy, getDashboard } from "../../api/client";

// The dashboard endpoint, one part at a time (#832). Every caller asking for
// the same part shares the key, so a page load asks for it once: the sidebar,
// the dashboard and goals share the balances, and the figures at the head of
// the dashboard share the income/expense series with its chart.

/** The accounts with their balances, and the totals. */
export const dashboardBalancesQuery = (walletId: number) =>
  queryOptions({
    queryKey: ["dashboard", walletId, "balances"],
    queryFn: () => getDashboard(walletId, undefined, undefined, undefined, undefined, ["balances"]),
    enabled: walletId > 0,
  });

/** The income/expense series over the trailing months (0 = every month). */
export const dashboardFlowQuery = (walletId: number, months: number) =>
  queryOptions({
    queryKey: ["dashboard", walletId, "flow", months],
    queryFn: () => getDashboard(walletId, undefined, undefined, undefined, months, ["flow"]),
    enabled: walletId > 0,
  });

/** Where the money went in [from, to], by category or payee. */
export const dashboardSpendingQuery = (
  walletId: number,
  from: string,
  to: string,
  groupBy: DashboardGroupBy,
) =>
  queryOptions({
    queryKey: ["dashboard", walletId, "spending", from, to, groupBy],
    queryFn: () => getDashboard(walletId, from, to, groupBy, undefined, ["spending"]),
    enabled: walletId > 0,
  });
