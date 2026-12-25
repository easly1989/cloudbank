import type { ScheduleUnit } from "./automation";
import { api } from "./core";

// --- Wallets ---

export interface Wallet {
  id: number;
  title: string;
  ownerName: string;
  baseCurrencyId?: number | null;
  role: "owner" | "member";
  createdAt: string;
  /** Auto-post scheduled transactions up to N months ahead (0..3). */
  schedulePostMonths: number;
  /** When set, the Bills view lists only this category's schedules. */
  billsCategoryId?: number | null;
}

export interface WalletInput {
  title: string;
  ownerName?: string;
  baseCurrency?: string;
  schedulePostMonths?: number;
  billsCategoryId?: number | null;
}

export const listWallets = () => api.get<Wallet[]>("/api/v1/wallets");

export const createWallet = (body: WalletInput) => api.post<Wallet>("/api/v1/wallets", body);

export const updateWallet = (id: number, body: WalletInput) =>
  api.patch<Wallet>(`/api/v1/wallets/${id}`, body);

export const deleteWallet = (id: number) => api.del<void>(`/api/v1/wallets/${id}`);

// --- Currencies ---

export interface CatalogEntry {
  code: string;
  name: string;
  symbol: string;
  fracDigits: number;
  symbolPrefix: boolean;
}

export interface Currency {
  id: number;
  isoCode: string;
  name: string;
  symbol: string;
  symbolPrefix: boolean;
  decimalChar: string;
  groupChar: string;
  fracDigits: number;
  isBase: boolean;
  /** What one unit is worth in the base currency. */
  rate: number;
  rateUpdatedAt?: string;
  /** The date of its latest recorded rate, and where it came from: "manual",
      or the provider ("frankfurter", the ECB's rates). */
  rateDate?: string;
  rateSource?: string;
}

export interface CurrencyUpdate {
  rate?: number;
  symbol?: string;
  symbolPrefix?: boolean;
  decimalChar?: string;
  groupChar?: string;
  fracDigits?: number;
}

export const getCurrencyCatalog = () => api.get<CatalogEntry[]>("/api/v1/catalog/currencies");

export const listCurrencies = (walletId: number) =>
  api.get<Currency[]>(`/api/v1/wallets/${walletId}/currencies`);

export const addCurrency = (walletId: number, isoCode: string, makeBase = false) =>
  api.post<Currency>(`/api/v1/wallets/${walletId}/currencies`, { isoCode, makeBase });

export const updateCurrency = (walletId: number, currencyId: number, patch: CurrencyUpdate) =>
  api.patch<Currency>(`/api/v1/wallets/${walletId}/currencies/${currencyId}`, patch);

export const setBaseCurrency = (walletId: number, currencyId: number) =>
  api.post<void>(`/api/v1/wallets/${walletId}/currencies/${currencyId}/base`);

export const deleteCurrency = (walletId: number, currencyId: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/currencies/${currencyId}`);

export interface RateRefreshResult {
  date: string;
  updated: string[];
  unsupported: string[];
  providerError?: string;
}

export const refreshRates = (walletId: number) =>
  api.post<RateRefreshResult>(`/api/v1/wallets/${walletId}/currencies/refresh`);

// --- Accounts ---

export type AccountType =
  "bank" | "cash" | "checking" | "savings" | "creditcard" | "liability" | "asset" | "investment";

export interface Account {
  id: number;
  name: string;
  type: AccountType;
  currencyId: number;
  institution: string;
  /** The account number; on a bank account, the IBAN (#775). */
  number: string;
  /** BIC/SWIFT of a bank account (#775). */
  bic: string;
  initialBalance: number;
  minimumBalance: number;
  /** Today's balance: initial + transactions dated on/before today. */
  balance: number;
  /** Initial + all transactions, including future-dated. */
  futureBalance: number;
  /** Initial + the reconciled transactions dated on/before today (#564). */
  reconciledBalance: number;
  /** The latest reconciled transaction's date; absent when there is none. */
  lastReconciled?: string;
  /** Latest recorded valuation (asset accounts only); replaces balance when present. */
  value?: number;
  closed: boolean;
  noSummary: boolean;
  noBudget: boolean;
  noReport: boolean;
  position: number;
  groupName: string;
  notes: string;
  website: string;
  /** HomeBank payment mode 0..11 pre-filled for new transactions in this account. */
  defaultPaymentMode: number;
  createdAt: string;
  currencyCode: string;
  currencySymbol: string;
  currencySymbolPrefix: boolean;
  currencyDecimalChar: string;
  currencyGroupChar: string;
  currencyFracDigits: number;
}

export interface AccountInput {
  name: string;
  type: AccountType;
  currencyId?: number;
  institution?: string;
  number?: string;
  bic?: string;
  initialBalance?: number;
  minimumBalance?: number;
  closed?: boolean;
  noSummary?: boolean;
  noBudget?: boolean;
  noReport?: boolean;
  groupName?: string;
  notes?: string;
  website?: string;
  defaultPaymentMode?: number;
}

export const listAccounts = (walletId: number) =>
  api.get<Account[]>(`/api/v1/wallets/${walletId}/accounts`);

export const createAccount = (walletId: number, body: AccountInput) =>
  api.post<Account>(`/api/v1/wallets/${walletId}/accounts`, body);

export const updateAccount = (walletId: number, accountId: number, body: AccountInput) =>
  api.patch<Account>(`/api/v1/wallets/${walletId}/accounts/${accountId}`, body);

export const deleteAccount = (walletId: number, accountId: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/accounts/${accountId}`);

// --- Categories ---

export interface Category {
  id: number;
  parentId?: number | null;
  name: string;
  isIncome: boolean;
  noBudget: boolean;
  noReport: boolean;
}

export interface CategoryInput {
  name: string;
  parentId?: number | null;
  isIncome?: boolean;
  noBudget?: boolean;
  noReport?: boolean;
}

export interface CategoryUsage {
  subcategories: number;
  payees: number;
  transactions: number;
}

export const listCategories = (walletId: number) =>
  api.get<Category[]>(`/api/v1/wallets/${walletId}/categories`);

export const createCategory = (walletId: number, body: CategoryInput) =>
  api.post<Category>(`/api/v1/wallets/${walletId}/categories`, body);

export const updateCategory = (walletId: number, id: number, body: CategoryInput) =>
  api.patch<Category>(`/api/v1/wallets/${walletId}/categories/${id}`, body);

export const deleteCategory = (walletId: number, id: number, reassignTo?: number) => {
  const q = reassignTo ? `?reassignTo=${reassignTo}` : "";
  return api.del<void>(`/api/v1/wallets/${walletId}/categories/${id}${q}`);
};

/** What one category held in a period (#552). */
export interface CategoryActivity {
  categoryId: number;
  /** Lines in the period: a split counts once per line. */
  count: number;
  /** Their sum, in the base currency's minor units. */
  amount: number;
  /** The latest line on or before the period's end, however long ago. */
  lastDate: string;
}

export interface CategoryActivityResult {
  from: string;
  to: string;
  /** Every category with a line up to `to`; one never used is absent. */
  categories: CategoryActivity[];
  currency: {
    code: string;
    symbol: string;
    symbolPrefix: boolean;
    decimalChar: string;
    groupChar: string;
    fracDigits: number;
  } | null;
}

export const getCategoryActivity = (walletId: number, from: string, to: string) =>
  api.get<CategoryActivityResult>(
    `/api/v1/wallets/${walletId}/categories/activity?from=${from}&to=${to}`,
  );

export const getCategoryUsage = (walletId: number, id: number) =>
  api.get<CategoryUsage>(`/api/v1/wallets/${walletId}/categories/${id}/usage`);

export const mergeCategory = (walletId: number, id: number, targetId: number) =>
  api.post<void>(`/api/v1/wallets/${walletId}/categories/${id}/merge`, { targetId });

// --- Payees ---

export interface Payee {
  id: number;
  name: string;
  defaultCategoryId?: number | null;
  defaultPaymentMode?: number | null;
}

export interface PayeeInput {
  name: string;
  defaultCategoryId?: number | null;
  defaultPaymentMode?: number | null;
}

export const listPayees = (walletId: number) =>
  api.get<Payee[]>(`/api/v1/wallets/${walletId}/payees`);

export const createPayee = (walletId: number, body: PayeeInput) =>
  api.post<Payee>(`/api/v1/wallets/${walletId}/payees`, body);

export const updatePayee = (walletId: number, id: number, body: PayeeInput) =>
  api.patch<Payee>(`/api/v1/wallets/${walletId}/payees/${id}`, body);

export const deletePayee = (walletId: number, id: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/payees/${id}`);

export const mergePayee = (walletId: number, id: number, targetId: number) =>
  api.post<void>(`/api/v1/wallets/${walletId}/payees/${id}/merge`, { targetId });

/** A payee's latest transaction on or before `to`, voided ones left out (#819). */
export interface PayeeLast {
  date: string;
  amount: number;
  currencyCode: string;
}

export const getPayeeLast = (walletId: number, id: number, to: string) =>
  api.get<{ last: PayeeLast | null }>(
    `/api/v1/wallets/${walletId}/payees/${id}/last?to=${encodeURIComponent(to)}`,
  );

/** One clean name for some payees (#708); rule, when set, adds a "payee contains" rule. */
export interface PayeeCleanupGroup {
  name: string;
  payeeIds: number[];
  rule?: string;
}

/** A cleanup applied: clean payees, payees renamed or merged, rules added. */
export interface PayeeCleanupSummary {
  payees: number;
  names: number;
  rules: number;
  createdAt: string;
}

export const payeeCleanupKey = (walletId: number) => ["payee-cleanup", walletId] as const;

export const cleanUpPayees = (walletId: number, groups: PayeeCleanupGroup[]) =>
  api.post<PayeeCleanupSummary>(`/api/v1/wallets/${walletId}/payees/cleanup`, { groups });

export const getLastPayeeCleanup = (walletId: number) =>
  api.get<{ cleanup: PayeeCleanupSummary | null }>(`/api/v1/wallets/${walletId}/payees/cleanup`);

export const undoPayeeCleanup = (walletId: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/payees/cleanup`);

/** What one payee held in a period, and what it is usually given (#554). */
export interface PayeeActivity {
  payeeId: number;
  count: number;
  /** Their sum, in the base currency's minor units. */
  amount: number;
  /** The latest transaction on or before the period's end, however long ago. */
  lastDate: string;
  /** The category most of its plain transactions went to, how many did, and
      how many had a category at all. */
  usualCategoryId?: number;
  usualCategoryCount: number;
  categorisedCount: number;
  /** The payment mode it was most often paid with, "none" aside. */
  usualPaymentMode?: number;
}

export interface PayeeActivityResult {
  from: string;
  to: string;
  /** Every payee with a transaction up to `to`; one never used is absent. */
  payees: PayeeActivity[];
  currency: CurrencyInfo | null;
}

export const getPayeeActivity = (walletId: number, from: string, to: string) =>
  api.get<PayeeActivityResult>(`/api/v1/wallets/${walletId}/payees/activity?from=${from}&to=${to}`);

export interface CurrencyInfo {
  code: string;
  symbol: string;
  symbolPrefix: boolean;
  decimalChar: string;
  groupChar: string;
  fracDigits: number;
}

// --- Vehicles ---

export interface Vehicle {
  id: number;
  name: string;
  plate: string;
  notes: string;
}

export interface VehicleInput {
  name: string;
  plate?: string;
  notes?: string;
}

export const listVehicles = (walletId: number) =>
  api.get<Vehicle[]>(`/api/v1/wallets/${walletId}/vehicles`);

export const createVehicle = (walletId: number, body: VehicleInput) =>
  api.post<Vehicle>(`/api/v1/wallets/${walletId}/vehicles`, body);

export const updateVehicle = (walletId: number, id: number, body: VehicleInput) =>
  api.patch<Vehicle>(`/api/v1/wallets/${walletId}/vehicles/${id}`, body);

export const deleteVehicle = (walletId: number, id: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/vehicles/${id}`);

// --- Savings goals ---

export interface Goal {
  id: number;
  name: string;
  targetAmount: number;
  targetDate: string | null;
  accountId: number | null;
  note: string;
  position: number;
  saved: number;
  /** The civil date it was closed (reached and done with, or given up on); null while open. */
  closedOn: string | null;
}

export interface GoalInput {
  name: string;
  targetAmount: number;
  targetDate?: string | null;
  accountId?: number | null;
  note?: string;
}

export interface GoalContribution {
  id: number;
  goalId: number;
  date: string;
  amount: number;
  note: string;
  /** Added by a repeat. */
  scheduled?: boolean;
}

export interface GoalContributionInput {
  date: string;
  amount: number;
  note?: string;
}

export const listGoals = (walletId: number) => api.get<Goal[]>(`/api/v1/wallets/${walletId}/goals`);

export const createGoal = (walletId: number, body: GoalInput) =>
  api.post<Goal>(`/api/v1/wallets/${walletId}/goals`, body);

export const updateGoal = (walletId: number, id: number, body: GoalInput) =>
  api.patch<Goal>(`/api/v1/wallets/${walletId}/goals/${id}`, body);

export const deleteGoal = (walletId: number, id: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/goals/${id}`);

/** Close a goal into the history on the reader's civil date. */
export const closeGoal = (walletId: number, id: number, date: string) =>
  api.post<Goal>(`/api/v1/wallets/${walletId}/goals/${id}/close`, { date });

export const reopenGoal = (walletId: number, id: number) =>
  api.post<Goal>(`/api/v1/wallets/${walletId}/goals/${id}/reopen`);

export const listGoalContributions = (walletId: number, goalId: number) =>
  api.get<GoalContribution[]>(`/api/v1/wallets/${walletId}/goals/${goalId}/contributions`);

export const addGoalContribution = (
  walletId: number,
  goalId: number,
  body: GoalContributionInput,
) => api.post<GoalContribution>(`/api/v1/wallets/${walletId}/goals/${goalId}/contributions`, body);

export const deleteGoalContribution = (walletId: number, goalId: number, contribId: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/goals/${goalId}/contributions/${contribId}`);

/** A scheduled put-in (+) or take-out (−) of a goal (#966). */
export interface GoalRepeat {
  id: number;
  goalId: number;
  amount: number;
  note: string;
  unit: ScheduleUnit;
  everyN: number;
  /** The first date, and how many occurrences are behind. */
  startDate: string;
  done: number;
  nextDate: string;
  untilReached: boolean;
  endDate: string | null;
}

export interface GoalRepeatInput {
  /** The next occurrence. */
  date: string;
  amount: number;
  note?: string;
  unit: ScheduleUnit;
  everyN: number;
  untilReached?: boolean;
  endDate?: string | null;
}

const goalRepeats = (walletId: number, goalId: number) =>
  `/api/v1/wallets/${walletId}/goals/${goalId}/repeats`;

export const listGoalRepeats = (walletId: number, goalId: number) =>
  api.get<GoalRepeat[]>(goalRepeats(walletId, goalId));

export const createGoalRepeat = (walletId: number, goalId: number, body: GoalRepeatInput) =>
  api.post<GoalRepeat>(goalRepeats(walletId, goalId), body);

export const updateGoalRepeat = (
  walletId: number,
  goalId: number,
  id: number,
  body: GoalRepeatInput,
) => api.patch<GoalRepeat>(`${goalRepeats(walletId, goalId)}/${id}`, body);

export const deleteGoalRepeat = (walletId: number, goalId: number, id: number) =>
  api.del<void>(`${goalRepeats(walletId, goalId)}/${id}`);

// --- Asset valuations (asset/investment accounts) ---

export interface AssetValuation {
  id: number;
  accountId: number;
  date: string;
  /** Minor units, account currency. */
  value: number;
  note: string;
}

export interface AssetValuationInput {
  date: string;
  value: number;
  note: string;
}

export const listAssetValuations = (walletId: number, accountId: number) =>
  api.get<AssetValuation[]>(`/api/v1/wallets/${walletId}/accounts/${accountId}/valuations`);

export const addAssetValuation = (walletId: number, accountId: number, body: AssetValuationInput) =>
  api.post<AssetValuation>(`/api/v1/wallets/${walletId}/accounts/${accountId}/valuations`, body);

export const updateAssetValuation = (
  walletId: number,
  accountId: number,
  valuationId: number,
  body: AssetValuationInput,
) =>
  api.patch<AssetValuation>(
    `/api/v1/wallets/${walletId}/accounts/${accountId}/valuations/${valuationId}`,
    body,
  );

export const deleteAssetValuation = (walletId: number, accountId: number, valuationId: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/accounts/${accountId}/valuations/${valuationId}`);
