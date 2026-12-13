import { api } from "./core";
import type { AccountType, CurrencyInfo } from "./structure";
import type { Schedule } from "./automation";

// --- Dashboard ---

export interface DashboardAccount {
  id: number;
  name: string;
  type: AccountType;
  groupName: string;
  closed: boolean;
  noSummary: boolean;
  bank: number;
  today: number;
  future: number;
  currency: CurrencyInfo;
  currencyId: number;
}

export interface CategorySlice {
  categoryId: number;
  name: string;
  amount: number;
}

export interface MonthPoint {
  month: string; // YYYY-MM
  income: number; // positive magnitude, base currency
  expense: number; // positive magnitude, base currency
}

export interface Dashboard {
  accounts: DashboardAccount[];
  totals: { bank: number; today: number; future: number };
  baseCurrency: CurrencyInfo | null;
  topCategories: CategorySlice[];
  incomeExpense: MonthPoint[];
  from: string;
  to: string;
  upcoming: Schedule[];
}

export type DashboardGroupBy = "category" | "payee";

/** A part of the dashboard a call can ask for alone (#832). */
export type DashboardPart = "balances" | "spending" | "flow";

export const getDashboard = (
  walletId: number,
  from?: string,
  to?: string,
  groupBy?: DashboardGroupBy,
  ieMonths?: number,
  include?: DashboardPart[],
) => {
  const params = new URLSearchParams();
  if (from && to) {
    params.set("from", from);
    params.set("to", to);
  }
  if (groupBy) params.set("groupBy", groupBy);
  if (ieMonths != null) params.set("ieMonths", String(ieMonths));
  if (include?.length) params.set("include", include.join(","));
  const q = params.toString();
  return api.get<Dashboard>(`/api/v1/wallets/${walletId}/dashboard${q ? `?${q}` : ""}`);
};

// --- Pins (#903) ---

export type PinKind = "account" | "budget" | "goal" | "report";

/** One item the signed-in user pinned to this wallet's dashboard. */
export interface DashboardPin {
  id: number;
  kind: PinKind;
  accountId?: number;
  /** A budget line: its category. */
  categoryId?: number;
  goalId?: number;
  /** A report: the Reports page's query string. */
  report?: string;
  createdAt: string;
}

export type DashboardPinInput = Omit<DashboardPin, "id" | "createdAt">;

export const listDashboardPins = (walletId: number) =>
  api.get<DashboardPin[]>(`/api/v1/wallets/${walletId}/dashboard/pins`);

export const addDashboardPin = (walletId: number, pin: DashboardPinInput) =>
  api.post<DashboardPin>(`/api/v1/wallets/${walletId}/dashboard/pins`, pin);

export const removeDashboardPin = (walletId: number, id: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/dashboard/pins/${id}`);
