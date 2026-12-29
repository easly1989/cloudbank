import { api, downloadFile, reconciledLimit } from "./core";
import type { Split } from "./ledger";

// --- Templates ---

export interface Template {
  id: number;
  name: string;
  accountId?: number | null;
  amount: number;
  paymentMode: number;
  status: number;
  info: string;
  payeeId?: number | null;
  categoryId?: number | null;
  memo: string;
  tags: string[];
  isSplit: boolean;
  isTransfer: boolean;
  toAccountId?: number | null;
  splits?: Split[];
  createdAt: string;
}

export interface TemplateInput {
  name: string;
  accountId?: number | null;
  amount?: number;
  paymentMode?: number;
  status?: number;
  info?: string;
  payeeId?: number | null;
  categoryId?: number | null;
  memo?: string;
  tags?: string[];
  isTransfer?: boolean;
  toAccountId?: number | null;
  splits?: Split[];
}

export const listTemplates = (walletId: number) =>
  api.get<Template[]>(`/api/v1/wallets/${walletId}/templates`);

export const createTemplate = (walletId: number, body: TemplateInput) =>
  api.post<Template>(`/api/v1/wallets/${walletId}/templates`, body);

export const updateTemplate = (walletId: number, id: number, body: TemplateInput) =>
  api.patch<Template>(`/api/v1/wallets/${walletId}/templates/${id}`, body);

export const createTemplateFromTransaction = (
  walletId: number,
  transactionId: number,
  name: string,
) =>
  api.post<Template>(`/api/v1/wallets/${walletId}/templates/from-transaction/${transactionId}`, {
    name,
  });

export const deleteTemplate = (walletId: number, id: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/templates/${id}`);

/** How often a template was used: transactions made from it in [from, to], and the latest. */
export interface TemplateUsage {
  templateId: number;
  count: number;
  lastDate: string;
}

export const getTemplateUsage = (walletId: number, from: string, to: string) =>
  api.get<TemplateUsage[]>(`/api/v1/wallets/${walletId}/templates/usage?from=${from}&to=${to}`);

// --- Schedules ---

export type ScheduleUnit = "day" | "week" | "month" | "year";

export interface Schedule {
  id: number;
  templateId: number;
  templateName: string;
  templateAmount: number;
  templateIsTransfer: boolean;
  unit: ScheduleUnit;
  everyN: number;
  nextDue: string;
  weekendMode: number;
  remaining?: number | null;
  postAdvance: number;
  autoPost: boolean;
  lastPosted?: string;
  /** The template's payee (#723); absent when it has none. */
  payeeId?: number;
  payeeName?: string;
  /** How many of the transactions it registered have no payee. */
  withoutPayee: number;
}

export interface ScheduleInput {
  templateId: number;
  unit: ScheduleUnit;
  everyN: number;
  nextDue: string;
  weekendMode?: number;
  remaining?: number | null;
  postAdvance?: number;
  autoPost?: boolean;
}

export const listSchedules = (walletId: number) =>
  api.get<Schedule[]>(`/api/v1/wallets/${walletId}/schedules`);

export const listUpcomingSchedules = (walletId: number, before?: string) => {
  const q = before ? `?before=${before}` : "";
  return api.get<Schedule[]>(`/api/v1/wallets/${walletId}/schedules/upcoming${q}`);
};

export const createSchedule = (walletId: number, body: ScheduleInput) =>
  api.post<Schedule>(`/api/v1/wallets/${walletId}/schedules`, body);

export const updateSchedule = (walletId: number, id: number, body: ScheduleInput) =>
  api.patch<Schedule>(`/api/v1/wallets/${walletId}/schedules/${id}`, body);

export const deleteSchedule = (walletId: number, id: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/schedules/${id}`);

/** Changes to one posting of a schedule; what is left out comes from the schedule. */
export interface SchedulePostInput {
  /** The occurrence meant, by the schedule's nextDue; refused when it is past. */
  nextDue?: string;
  amount?: number;
  date?: string;
  status?: number;
}

export const postScheduleNow = (walletId: number, id: number, body: SchedulePostInput) =>
  api.post<void>(`/api/v1/wallets/${walletId}/schedules/${id}/post`, body);

export type OccurrenceState = "registered" | "due" | "overdue";

/** One date a schedule comes due on: registered already, or still to register. */
export interface ScheduleOccurrence {
  /** Null for a transaction whose schedule has since ended. */
  scheduleId: number | null;
  templateId: number;
  name: string;
  date: string;
  amount: number;
  accountId: number;
  isTransfer: boolean;
  isSplit: boolean;
  autoPost: boolean;
  state: OccurrenceState;
  transactionId?: number;
  status?: number;
  /** The schedule's first unregistered occurrence: the one Register and Skip act on. */
  next: boolean;
  /** On the next one only: its due date before the weekend rule. */
  nextDue?: string;
}

export interface ScheduleCalendar {
  from: string;
  to: string;
  today: string;
  occurrences: ScheduleOccurrence[];
}

export const getScheduleCalendar = (walletId: number, from: string, to: string, today: string) =>
  api.get<ScheduleCalendar>(
    `/api/v1/wallets/${walletId}/schedules/calendar?from=${from}&to=${to}&today=${today}`,
  );

export const skipSchedule = (walletId: number, id: number, nextDue?: string) =>
  api.post<void>(`/api/v1/wallets/${walletId}/schedules/${id}/skip`, { nextDue });

export type ProposalCadence = "weekly" | "monthly" | "quarterly" | "yearly";

/** A recurring payment found in the transactions that no schedule covers (#693). */
export interface ScheduleProposal {
  payeeId: number;
  payeeName: string;
  /** The account of the latest payment. */
  accountId: number;
  /** The usual amount, in the account's minor units. */
  amount: number;
  cadence: ProposalCadence;
  unit: ScheduleUnit;
  everyN: number;
  count: number;
  first: string;
  last: string;
  nextDue: string;
  /** What it adds up to in a year, in minor units. */
  yearly: number;
}

export const listScheduleProposals = (walletId: number, today: string) =>
  api.get<ScheduleProposal[]>(`/api/v1/wallets/${walletId}/schedules/proposals?today=${today}`);

export const ignoreScheduleProposal = (
  walletId: number,
  payeeId: number,
  cadence: ProposalCadence,
) => api.post<void>(`/api/v1/wallets/${walletId}/schedules/proposals/ignore`, { payeeId, cadence });

/** A private calendar address for the schedules: `/ical/{id}/{token}.ics` (#694). */
export interface CalendarFeed {
  id: number;
  token: string;
}

export const getCalendarFeed = (walletId: number) =>
  api.get<{ feed: CalendarFeed | null }>(`/api/v1/wallets/${walletId}/schedules/calendar-feed`);

/** Makes the address, or gives it a new token so the old one stops working. */
export const newCalendarFeed = (walletId: number) =>
  api.post<{ feed: CalendarFeed }>(`/api/v1/wallets/${walletId}/schedules/calendar-feed`);

export const deleteCalendarFeed = (walletId: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/schedules/calendar-feed`);

export const downloadScheduleCalendar = (walletId: number) =>
  downloadFile(`/api/v1/wallets/${walletId}/schedules/calendar.ics`, "cloudbank.ics");

/** Gives the schedule's payee to the transactions it registered without one. */
export const applySchedulePayee = (walletId: number, id: number) =>
  api.post<{ updated: number }>(`/api/v1/wallets/${walletId}/schedules/${id}/apply-payee`);

// --- Transfers ---

export interface Transfer {
  id: number;
  fromAccountId: number;
  toAccountId: number;
  date: string;
  fromAmount: number;
  toAmount: number;
  memo: string;
  status: number;
  txnFromId: number;
  txnToId: number;
  tags: string[];
}

export interface TransferInput {
  fromAccountId: number;
  toAccountId: number;
  date: string;
  fromAmount: number;
  toAmount?: number;
  memo?: string;
  status?: number;
  tags?: string[];
}

export const createTransfer = (walletId: number, body: TransferInput) =>
  api.post<Transfer>(`/api/v1/wallets/${walletId}/transfers`, body);

export const getTransfer = (walletId: number, id: number) =>
  api.get<Transfer>(`/api/v1/wallets/${walletId}/transfers/${id}`);

// `known`: as for a transaction's changes (ledger.ts).
export const updateTransfer = (walletId: number, id: number, body: TransferInput, known?: number) =>
  api.patch<Transfer>(`/api/v1/wallets/${walletId}/transfers/${id}`, body, reconciledLimit(known));

export const deleteTransfer = (walletId: number, id: number, known?: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/transfers/${id}`, reconciledLimit(known));

// --- Assignment rules ---

export type MatchField = "memo" | "payee" | "both" | "tag";
export type MatchType = "exact" | "contains" | "regex";

export interface Assignment {
  id: number;
  position: number;
  matchField: MatchField;
  matchType: MatchType;
  pattern: string;
  caseSensitive: boolean;
  matchAccountId?: number | null;
  setPayeeId?: number | null;
  setCategoryId?: number | null;
  setPaymentMode?: number | null;
  setInfo?: string | null;
  /** Added to the transactions it matches; a rule never removes a tag. */
  setTags: string[];
  applyOnManual: boolean;
  applyOnImport: boolean;
  /** List only: the transactions this rule is the first to match. */
  matches?: number;
  /** List only: the transactions it matches at all. */
  reach?: number;
}

export interface AssignmentInput {
  matchField: MatchField;
  matchType: MatchType;
  pattern: string;
  caseSensitive?: boolean;
  matchAccountId?: number | null;
  setPayeeId?: number | null;
  setCategoryId?: number | null;
  setPaymentMode?: number | null;
  setInfo?: string | null;
  setTags?: string[];
  applyOnManual?: boolean;
  applyOnImport?: boolean;
}

export interface MatchedTransaction {
  id: number;
  accountId: number;
  date: string;
  memo: string;
  payeeName: string;
  categoryId?: number | null;
  tags: string[];
}

/** The rule tester's dry run: what a rule would match, changing nothing. */
export interface RuleTest {
  count: number;
  /** Those a rule above it matches first. */
  taken: number;
  /** Those it would fill in that have no category. */
  withoutCategory: number;
  /** The most recent matches, newest first. */
  latest: MatchedTransaction[];
}

export interface Suggestion {
  matched: boolean;
  payeeId?: number | null;
  categoryId?: number | null;
  paymentMode?: number | null;
  info?: string | null;
  tags?: string[];
}

export const listAssignments = (walletId: number) =>
  api.get<Assignment[]>(`/api/v1/wallets/${walletId}/assignments`);

export const createAssignment = (walletId: number, body: AssignmentInput) =>
  api.post<Assignment>(`/api/v1/wallets/${walletId}/assignments`, body);

export const updateAssignment = (walletId: number, id: number, body: AssignmentInput) =>
  api.patch<Assignment>(`/api/v1/wallets/${walletId}/assignments/${id}`, body);

export const deleteAssignment = (walletId: number, id: number) =>
  api.del<void>(`/api/v1/wallets/${walletId}/assignments/${id}`);

export const reorderAssignments = (walletId: number, ids: number[]) =>
  api.post<void>(`/api/v1/wallets/${walletId}/assignments/reorder`, { ids });

/** id is the rule being edited (omit for a new one). */
export const testAssignment = (walletId: number, body: AssignmentInput & { id?: number }) =>
  api.post<RuleTest>(`/api/v1/wallets/${walletId}/assignments/test`, body);

/** With assignmentId, only the transactions that rule matches first. */
export const applyAssignments = (
  walletId: number,
  opts: { accountId?: number | null; assignmentId?: number | null; onlyFillEmpty: boolean },
) => api.post<{ changed: number }>(`/api/v1/wallets/${walletId}/assignments/apply`, opts);

export const suggestAssignment = (
  walletId: number,
  memo: string,
  payee: string,
  accountId = 0,
  tags: string[] = [],
) =>
  api.post<Suggestion>(`/api/v1/wallets/${walletId}/assignments/suggest`, {
    memo,
    payee,
    tags,
    accountId,
  });
