import { api, downloadFile, reconciledLimit } from "./core";

// --- Auth, setup and admin ---

export interface Preferences {
  dateFormat?: string;
  startScreen?: string;
  defaultAccountId?: number;
  /** Register column visibility, keyed by column id (payee/category/note/status/runningBalance). */
  registerColumns?: Record<string, boolean>;
  /** Register column order, by column id. Stale or missing ids are normalized on load. */
  registerColumnOrder?: string[];
  /** Register column widths in pixels, keyed by column id. Absent = the default width. */
  registerColumnWidths?: Record<string, number>;
  /**
   * The register's text column that takes the free width, in every account.
   * Absent = Payee, the one that always has; see registerColumns.columnTracks.
   */
  registerGrowColumn?: "category" | "note";
  /** Which register column is sorted, and how. Absent = the ledger’s own chronological order. */
  registerSort?: { id: string; desc: boolean };
  /**
   * Where each field of the entry sheet sits: "base" or "more" (under More
   * details), keyed by field id. Absent keys take the defaults in
   * components/entryFields.ts.
   */
  entryFields?: Record<string, string>;
  /** What a new entry starts from: the date ("today" | "last") and the status code. */
  entryDefaults?: { date?: "today" | "last"; status?: number };
  /** HomeBank-style lenient amount entry (accept "." or "," as decimal). Default on. */
  smartAmountInput?: boolean;
  /** Collapse the desktop sidebar to an icon-only rail. */
  sidebarCollapsed?: boolean;
  /** How the categories page lays them out on a desktop (#552). Absent = rows. */
  categoriesView?: "rows" | "index";
  /**
   * Which of the three balances to show — on the overview and above the
   * register, which are the same question asked in two places. Absent = today
   * alone; see pickBalances.
   */
  registerBalances?: string[];
  /** What the register shows on hover (#878). Absent = the text a cell cuts off. */
  registerTip?: "none" | "text" | "row";
  /** How long the pointer rests before the tip shows, in ms. Absent = 500. */
  registerTipDelay?: number;
  /** Show the tip on the row the keyboard cursor stops on. Absent = on. */
  registerTipKeys?: boolean;
  /** Accent (Mantine primary) colour name, e.g. "cloudbank", "teal". */
  themeAccent?: string;
  /**
   * Account ids whose balance is shown at the foot of the sidebar. Empty or
   * absent means the strip is off, which is the default: it is a glance, not a
   * second account list, so it is opt-in and capped at three (see
   * SIDEBAR_ACCOUNTS_MAX).
   */
  sidebarAccountIds?: number[];
  /** Sidebar nav order, by route id (e.g. "/accounts"). Legacy, superseded by navLayout. */
  navOrder?: string[];
  /** Pinned sidebar nav route ids. Legacy, superseded by navLayout. */
  navPinned?: string[];
  /**
   * Customizable sidebar navigation layout: ordered groups of items and
   * separators, with hidden flags and user-created groups. Normalized on load
   * (see components/navLayout.ts); the Settings group is locked.
   */
  navLayout?: {
    version: number;
    groups: {
      id: string;
      labelKey?: string;
      label?: string;
      hidden?: boolean;
      locked?: boolean;
      entries: (
        { kind: "item"; to: string; hidden?: boolean } | { kind: "separator"; id: string }
      )[];
    }[];
  };
  /**
   * Dashboard widget layout. Legacy shape ({ order, hidden, spans }) is migrated
   * on load into the free-form 2D model ({ version: 2, widgets: [...] }); see
   * components/dashboard/layout.ts.
   */
  dashboardLayout?:
    | { order: string[]; hidden: string[]; spans?: Record<string, string> }
    | {
        version: 2;
        widgets: { id: string; type: string; x: number; y: number; w: number; h: number }[];
      };
  /**
   * How far back the overview looks: a date preset, or absent for all time.
   * Widgets follow it unless they pin a period of their own.
   */
  dashboardPeriod?: string;
  /**
   * Which dashboard the user sees: the fixed Base one, Base made to measure
   * (custom, "Personalizzata") or the free grid of before (classic). Absent:
   * derived from the saved layout (#814).
   */
  dashboardMode?: "base" | "custom" | "classic";
  /** Personalizzata's sections, as the user arranged them; absent: Base (#814). */
  dashboardSections?: unknown;
  /** The new version whose card an admin closed, and when (#582): a stable
      release stays hidden until the next one, a nightly for a week. */
  updateDismissed?: { version: string; at: string };
  /** Whether the footer shows (#513). Default on; its contents are also in
      Settings › About, which the AGPL needs in reach when it is off. */
  showFooter?: boolean;
  /** Saved report configurations (Statistics/Trend), scoped per wallet + tab. */
  reportViews?: SavedReportView[];
  /** When a backup of each wallet was last downloaded from here, by wallet id
      (#800): the server keeps no such date, and Settings › Home reminds. */
  lastBackupAt?: Record<string, string>;
}

/** A named, saved report configuration. `config` is the tab-specific state. */
export interface SavedReportView {
  id: string;
  walletId: number;
  tab: string;
  name: string;
  config: Record<string, unknown>;
}

export interface User {
  id: number;
  username: string;
  email: string;
  isAdmin: boolean;
  locale: string;
  theme: string;
  preferences: Preferences;
  /** Goes up with every save of the settings; a save sends it back (#576). */
  preferencesRevision?: number;
  disabled: boolean;
  twoFactorEnabled: boolean;
  createdAt: string;
  /** Only on /auth/me: an SSO identity is linked, so the password may be one
   *  the user never chose. */
  signsInWithSso?: boolean;
  /** Only on the admin's user list: how many passkeys; missing means none. */
  passkeyCount?: number;
}

export interface Credentials {
  username: string;
  email?: string;
  password: string;
  /** Second factor (TOTP or a recovery code); sent on the follow-up submit. */
  totpCode?: string;
}

/** Login returns the user, or a challenge when a second factor is required. */
export type LoginResult = User | { totpRequired: true };

export const isTotpChallenge = (r: LoginResult): r is { totpRequired: true } =>
  (r as { totpRequired?: boolean }).totpRequired === true;

export interface SetupStatus {
  needsSetup: boolean;
  /** The server runs inside the Android app, for one person with no password (#1003). */
  app?: boolean;
}

export const getSetupStatus = () => api.get<SetupStatus>("/api/v1/setup/status");

/** Android app only: keep the accounts on this phone. The person speaks `language`. */
export const startApp = (language: string) =>
  api.post<void>("/api/v1/app/start", {}, { "Accept-Language": language });

/** Public auth configuration: which login methods the login page should offer. */
export interface AuthConfig {
  oidc: { enabled: boolean; name: string };
  /** False when the server signs in through SSO only (#620): no password form,
   *  the first SSO sign-in sets it up, and recovery codes stand in for the
   *  provider when it is down. */
  passwordLogin: boolean;
  /** The login page offers passkeys (#798): never with SSO only or in the demo. */
  passkeys?: boolean;
}

export const getAuthConfig = () => api.get<AuthConfig>("/api/v1/auth/config");

/** Single sign-on as an administrator sets it in Settings (#796). The client
 *  secret never comes back: hasSecret says whether one is saved. */
export interface OidcSettings {
  /** env: the CB_OIDC_* variables set it, read-only. */
  source: "env" | "settings" | "none";
  enabled: boolean;
  reachable: boolean;
  /** CB_SECRET_KEY is set: without it nothing can be saved. */
  secretKey: boolean;
  ssoOnly: boolean;
  linkedUsers: number;
  issuer: string;
  clientId: string;
  hasSecret: boolean;
  redirectUrl: string;
  scopes: string;
  name: string;
  autoProvision: boolean;
  adminEmail: string;
}

export interface OidcSettingsInput {
  issuer: string;
  clientId: string;
  /** Empty keeps the saved one. */
  clientSecret: string;
  redirectUrl: string;
  scopes: string;
  name: string;
  autoProvision: boolean;
  adminEmail: string;
}

export const getOidcSettings = () => api.get<OidcSettings>("/api/v1/admin/oidc");
export const saveOidcSettings = (body: OidcSettingsInput) =>
  api.put<OidcSettings>("/api/v1/admin/oidc", body);
export const turnOffOidc = () => api.del<void>("/api/v1/admin/oidc");

export const postSetup = (body: Credentials) => api.post<User>("/api/v1/setup", body);

export const login = (body: Credentials) => api.post<LoginResult>("/api/v1/auth/login", body);

/** SSO-only servers: sign in with one access recovery code, which is used up. */
export const recoveryLogin = (username: string, code: string) =>
  api.post<{ user: User; remaining: number }>("/api/v1/auth/recovery", { username, code });

export const logout = () => api.post<void>("/api/v1/auth/logout");

/**
 * Demo build only: make a throwaway account with a year of made-up data and
 * sign in to it. The data is written in the language the reader has chosen.
 */
export const startDemo = (language: string) =>
  api.post<User>("/api/v1/demo/session", undefined, { "Accept-Language": language });

export const getMe = () => api.get<User>("/api/v1/auth/me");

export const updateMe = (body: {
  locale?: string;
  theme?: string;
  preferences?: Preferences;
  /** The revision the change started from: refused with 409 when stale. */
  preferencesRevision?: number;
}) => api.patch<User>("/api/v1/auth/me", body);

// --- Personal API tokens ---

export type ApiTokenScope = "read" | "write";

export interface ApiToken {
  id: string;
  name: string;
  scope: ApiTokenScope;
  prefix: string;
  createdAt: string;
  lastUsedAt?: string;
  expiresAt?: string;
}

export interface ApiTokenCreated {
  /** The plaintext token — returned once, never recoverable. */
  token: string;
  info: ApiToken;
}

export const listApiTokens = () => api.get<ApiToken[]>("/api/v1/auth/tokens");

export const createApiToken = (body: {
  name: string;
  scope: ApiTokenScope;
  expiresInDays?: number;
}) => api.post<ApiTokenCreated>("/api/v1/auth/tokens", body);

export const revokeApiToken = (id: string) => api.del<void>(`/api/v1/auth/tokens/${id}`);

// --- Two-factor authentication (TOTP) ---

export interface TotpSetup {
  secret: string;
  otpauthUri: string;
}

export const setup2fa = () => api.post<TotpSetup>("/api/v1/auth/2fa/setup");

export const enable2fa = (secret: string, code: string) =>
  api.post<{ recoveryCodes: string[] }>("/api/v1/auth/2fa/enable", { secret, code });

export const disable2fa = (password: string) =>
  api.post<void>("/api/v1/auth/2fa/disable", { password });

// --- Access recovery codes (SSO-only servers, #620) ---

export const getAccessCodes = () => api.get<{ remaining: number }>("/api/v1/auth/me/access-codes");

/** New codes, shown once; the old ones stop working. */
export const newAccessCodes = () => api.post<{ codes: string[] }>("/api/v1/auth/me/access-codes");

// --- Passkeys (#798); the WebAuthn side is in ../passkey.ts ---

export interface Passkey {
  id: number;
  name: string;
  createdAt: string;
  lastUsedAt?: string;
}

/** At most this many passkeys per user; the server refuses one more. */
export const MAX_PASSKEYS = 10;

/** The challenge's key comes back with the answer: each request its own. */
export const beginPasskeyLogin = () =>
  api.post<{ ceremony: string; options: unknown }>("/api/v1/auth/passkeys/login/begin");
export const finishPasskeyLogin = (ceremony: string, credential: unknown) =>
  api.post<User>("/api/v1/auth/passkeys/login/finish", { ceremony, credential });
export const listPasskeys = () => api.get<Passkey[]>("/api/v1/auth/me/passkeys");
/** 403 reauth_required when the sign-in is older than 10 minutes. */
export const beginPasskeyAdd = () => api.post<unknown>("/api/v1/auth/me/passkeys/begin");
export const finishPasskeyAdd = (name: string, credential: unknown) =>
  api.post<Passkey>("/api/v1/auth/me/passkeys/finish", { name, credential });
export const renamePasskey = (id: number, name: string) =>
  api.patch<void>(`/api/v1/auth/me/passkeys/${id}`, { name });
export const deletePasskey = (id: number) => api.del<void>(`/api/v1/auth/me/passkeys/${id}`);
/** Admin: take every passkey from a user who lost their device. */
export const deleteUserPasskeys = (id: number) =>
  api.del<void>(`/api/v1/admin/users/${id}/passkeys`);

// --- Linked phones (#980): the Android app's own access ---

export interface Phone {
  id: number;
  name: string;
  createdAt: string;
  lastSeenAt: string;
}

export const listPhones = () => api.get<Phone[]>("/api/v1/auth/phones");
/** The one-time code the link page hands to the app. */
export const createPhoneCode = (name: string, challenge: string) =>
  api.post<{ code: string }>("/api/v1/auth/phones/link", { name, challenge });
export const renamePhone = (id: number, name: string) =>
  api.patch<void>(`/api/v1/auth/phones/${id}`, { name });
export const unlinkPhone = (id: number) => api.del<void>(`/api/v1/auth/phones/${id}`);

/** Change your own password (#530). Every other session is signed out. */
export const changePassword = (currentPassword: string, newPassword: string) =>
  api.post<void>("/api/v1/auth/me/password", { currentPassword, newPassword });

// --- Integrity & backup ---

export interface IntegrityRow {
  id: number;
  accountId: number;
  date: string;
  amount: number;
  payeeName: string;
  categoryName: string;
  memo: string;
  isSplit: boolean;
}

export interface IntegrityIssue {
  type: string;
  description: string;
  suggestion: string;
  /** Rows still reported: 0 when all are set aside. */
  count: number;
  ids: number[];
  fixable: boolean;
  rows: IntegrityRow[];
  ignoredCount: number;
  ignored: IntegrityRow[];
}

export type IntegrityAction = "flip" | "ignore" | "unignore";

export const checkIntegrity = (walletId: number) =>
  api.get<{ issues: IntegrityIssue[] }>(`/api/v1/wallets/${walletId}/integrity`);

export const fixIntegrity = (walletId: number, type: string, known?: number) =>
  api.post<{ fixed: number }>(
    `/api/v1/wallets/${walletId}/integrity/fix`,
    { type },
    reconciledLimit(known),
  );

/** Acts on some of one issue's rows (#958): invert their sign, set them aside, or bring them back. */
export const resolveIntegrity = (
  walletId: number,
  type: string,
  action: IntegrityAction,
  ids: number[],
  known?: number,
) =>
  api.post<{ changed: number }>(
    `/api/v1/wallets/${walletId}/integrity/resolve`,
    { type, action, ids },
    reconciledLimit(known),
  );

export const restoreBackup = (file: File) =>
  api.postFile<{ walletId: number }>("/api/v1/backup/restore", file);

export const downloadWalletBackup = (walletId: number) =>
  downloadFile(`/api/v1/wallets/${walletId}/backup`, `wallet-${walletId}-backup.json`);

export const downloadWalletXHB = (walletId: number) =>
  downloadFile(`/api/v1/wallets/${walletId}/export/xhb`, `wallet-${walletId}.xhb`);

export const downloadHotBackup = () => downloadFile("/api/v1/admin/backup", "cloudbank-backup.db");

// --- Scheduled backups and the check of every wallet (#959) ---

export type BackupFrequency = "off" | "daily" | "weekly";

export interface KeptBackups {
  schedule: {
    frequency: BackupFrequency;
    keep: number;
    lastRunAt: string;
    /** Why the last run did not work; empty when it did. */
    lastError: "" | "interrupted" | "disk_full" | "attachment_missing" | "too_large" | "failed";
    /** False when the server runs no schedule (CB_BACKUP_INTERVAL=0). */
    enabled: boolean;
  };
  files: { name: string; size: number; createdAt: string }[];
}

/** The whole database's backups for null (administrators), else the wallet's (owner). */
const keptPath = (walletId: number | null) =>
  walletId === null ? "/api/v1/admin/backups" : `/api/v1/wallets/${walletId}/backups`;

export const getKeptBackups = (walletId: number | null) => api.get<KeptBackups>(keptPath(walletId));

export const setKeptSchedule = (
  walletId: number | null,
  frequency: BackupFrequency,
  keep: number,
) => api.put<KeptBackups>(`${keptPath(walletId)}/schedule`, { frequency, keep });

export const downloadKeptBackup = (walletId: number | null, name: string) =>
  downloadFile(`${keptPath(walletId)}/files/${encodeURIComponent(name)}`, name);

export const deleteKeptBackup = (walletId: number | null, name: string) =>
  api.del<void>(`${keptPath(walletId)}/files/${encodeURIComponent(name)}`);

export interface WalletIntegrity {
  id: number;
  title: string;
  issues: { type: string; count: number }[];
}

export const checkAllWallets = () =>
  api.get<{ wallets: WalletIntegrity[] }>("/api/v1/admin/integrity");

export const listUsers = () => api.get<User[]>("/api/v1/admin/users");

export interface CreateUserRequest {
  username: string;
  email?: string;
  /** Left out on an SSO-only server, where the email is what matters. */
  password?: string;
  isAdmin: boolean;
}

export const createUser = (body: CreateUserRequest) => api.post<User>("/api/v1/admin/users", body);

export const setUserDisabled = (id: number, disabled: boolean) =>
  api.post<void>(`/api/v1/admin/users/${id}/disable`, { disabled });

export const resetUserPassword = (id: number, password: string) =>
  api.post<void>(`/api/v1/admin/users/${id}/password`, { password });
