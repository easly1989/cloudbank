import { api } from "./core";

// --- Automatic bank sync (SimpleFIN) ---

export interface BankConnection {
  id: number;
  provider: string;
  name: string;
  createdAt: string;
  lastSyncedAt?: string;
  aspsp?: string;
  country?: string;
  validUntil?: string;
  autoSync?: boolean;
  /** Enable Banking only: what the bank has booked arrives cleared, not reconciled. */
  bookedAsCleared?: boolean;
  /** Hour of day background auto-sync runs, in UTC (0-23). */
  syncHour?: number;
  /** Weekdays background auto-sync may run on (0=Sunday .. 6=Saturday). */
  syncDays?: number[];
  /** Time of the last sync attempt (manual or background), RFC3339. */
  lastSyncAt?: string;
  /** Outcome of the last attempt. */
  lastSyncStatus?: "ok" | "partial" | "error";
  lastSyncMessage?: string;
  /** The CloudBank accounts this connection feeds (its links). */
  linkedAccountIds?: number[];
  /** Links whose bank account left the Enable Banking session (#870). */
  lostLinks?: { externalId: string; accountId: number }[];
  /** Session accounts a reconnect linked as the only candidate (callback only). */
  autoLinked?: string[];
}

export interface BankSyncAccountResult {
  externalId: string;
  name?: string;
  fetched: number;
  imported: number;
  reconciled: number;
  error?: string;
}

export interface BankSyncRun {
  id: number;
  ranAt: string;
  triggeredBy?: "manual" | "auto";
  status: "ok" | "partial" | "error";
  imported: number;
  reconciled: number;
  message?: string;
  accounts: BankSyncAccountResult[];
}

export interface BankRemoteAccount {
  externalId: string;
  name: string;
  number?: string;
  currency: string;
  balance: string;
  linkedAccountId?: number | null;
}

export interface BankSyncResult {
  imported: number;
  reconciled: number;
  accounts: number;
  failed?: number;
  warnings?: string[];
}

export const listBankConnections = (walletId: number) =>
  api.get<BankConnection[]>(`/api/v1/wallets/${walletId}/bank/connections`);

export const connectBank = (walletId: number, setupToken: string, name: string) =>
  api.post<{ connection: BankConnection; accounts?: BankRemoteAccount[] }>(
    `/api/v1/wallets/${walletId}/bank/connections`,
    { setupToken, name },
  );

/** Demo build only: connect the pretend bank, which reaches nothing. */
export const connectDemoBank = (walletId: number, name: string) =>
  api.post<{ connection: BankConnection; accounts?: BankRemoteAccount[] }>(
    `/api/v1/wallets/${walletId}/bank/demo/connect`,
    { name },
  );

export const removeBankConnection = (walletId: number, connId: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/bank/connections/${connId}`);

export const listBankRemoteAccounts = (walletId: number, connId: number) =>
  api.get<BankRemoteAccount[]>(`/api/v1/wallets/${walletId}/bank/connections/${connId}/accounts`);

export const linkBankAccount = (
  walletId: number,
  connId: number,
  externalId: string,
  accountId: number,
) =>
  api.post<void>(`/api/v1/wallets/${walletId}/bank/connections/${connId}/links`, {
    externalId,
    accountId,
  });

export const unlinkBankAccount = (walletId: number, connId: number, externalId: string) =>
  api.del<void>(
    `/api/v1/wallets/${walletId}/bank/connections/${connId}/links/${encodeURIComponent(externalId)}`,
  );

export const syncBankConnection = (walletId: number, connId: number) =>
  api.post<BankSyncResult>(`/api/v1/wallets/${walletId}/bank/connections/${connId}/sync`);

// --- Pluggy (Latin America, bring-your-own credentials) ---
//
// Banks are linked in Pluggy's own consumer app (Meu Pluggy), which yields an
// "item" id per institution; CloudBank only reads it. So there is no consent
// redirect here, unlike Enable Banking.

export interface PluggyConfig {
  configured: boolean;
  clientId?: string;
  configuredAt?: string;
}

export const getPluggyConfig = (walletId: number) =>
  api.get<PluggyConfig>(`/api/v1/wallets/${walletId}/bank/pluggy/config`);

export const setPluggyConfig = (
  walletId: number,
  input: { clientId: string; clientSecret: string },
) => api.put<void>(`/api/v1/wallets/${walletId}/bank/pluggy/config`, input);

export const deletePluggyConfig = (walletId: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/bank/pluggy/config`);

export const connectPluggy = (walletId: number, input: { itemId: string; name?: string }) =>
  api.post<{ connection: BankConnection; accounts?: BankRemoteAccount[] }>(
    `/api/v1/wallets/${walletId}/bank/pluggy/connect`,
    input,
  );

// --- Enable Banking (EU/PSD2, bring-your-own credentials) ---

export interface EnableBankingConfig {
  configured: boolean;
  appId?: string;
  environment?: string;
}

export interface EnableBankingBank {
  name: string;
  country: string;
  logo?: string;
}

export const getEnableBankingConfig = (walletId: number) =>
  api.get<EnableBankingConfig>(`/api/v1/wallets/${walletId}/bank/enablebanking/config`);

export const setEnableBankingConfig = (
  walletId: number,
  input: { appId: string; privateKey: string; environment: string },
) => api.put<void>(`/api/v1/wallets/${walletId}/bank/enablebanking/config`, input);

export const deleteEnableBankingConfig = (walletId: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/bank/enablebanking/config`);

export const listEnableBankingBanks = (walletId: number, country?: string) =>
  api.get<EnableBankingBank[]>(
    `/api/v1/wallets/${walletId}/bank/enablebanking/aspsps${
      country ? `?country=${encodeURIComponent(country)}` : ""
    }`,
  );

export const startEnableBankingAuth = (
  walletId: number,
  input: { aspspName: string; aspspCountry: string; name: string; redirectUrl: string },
) =>
  api.post<{ url: string; state: string }>(
    `/api/v1/wallets/${walletId}/bank/enablebanking/auth`,
    input,
  );

export const completeEnableBankingAuth = (
  walletId: number,
  input: { state: string; code: string },
) =>
  api.post<{ connection: BankConnection }>(
    `/api/v1/wallets/${walletId}/bank/enablebanking/callback`,
    input,
  );

export const reauthEnableBankingConnection = (
  walletId: number,
  connId: number,
  redirectUrl: string,
) =>
  api.post<{ url: string; state: string }>(
    `/api/v1/wallets/${walletId}/bank/connections/${connId}/reauth`,
    { redirectUrl },
  );

export const listBankConnectionSyncRuns = (walletId: number, connId: number) =>
  api.get<BankSyncRun[]>(`/api/v1/wallets/${walletId}/bank/connections/${connId}/history`);

export const clearBankConnectionSyncRuns = (walletId: number, connId: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/bank/connections/${connId}/history`);

export const setBankConnectionAutoSync = (walletId: number, connId: number, enabled: boolean) =>
  api.post<void>(`/api/v1/wallets/${walletId}/bank/connections/${connId}/auto-sync`, { enabled });

export const setBankConnectionBookedAsCleared = (
  walletId: number,
  connId: number,
  enabled: boolean,
) =>
  api.post<void>(`/api/v1/wallets/${walletId}/bank/connections/${connId}/booked-as-cleared`, {
    enabled,
  });

export const setBankConnectionSchedule = (
  walletId: number,
  connId: number,
  schedule: { hour: number; days: number[] },
) => api.post<void>(`/api/v1/wallets/${walletId}/bank/connections/${connId}/schedule`, schedule);
