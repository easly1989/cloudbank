import {
  Button,
  Card,
  Checkbox,
  Group,
  Menu,
  Stack,
  Switch,
  Text,
  TextInput,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import { useDisclosure, useHotkeys, useMediaQuery } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import {
  IconArrowUp,
  IconChecklist,
  IconColumns3,
  IconFilter,
  IconInfoCircle,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconSquareCheck,
  IconUpload,
  IconWallet,
  IconX,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { EmptyState } from "../components/EmptyState";
import { FigureStrip } from "../components/FigureStrip";
import { ShortLabel } from "../components/ShortLabel";
import { FilterChips } from "../components/FilterChips";
import { PageHeader } from "../components/PageHeader";
import { TopBarMenuButton } from "../components/TopBar";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import {
  type Account,
  type BulkField,
  type ReconciledCount,
  type RegisterRow,
  type RegisterWindow,
  type Transaction,
  bulkDeleteTransactions,
  bulkEditTransactions,
  bulkTagTransactions,
  countReconciled,
  createTemplateFromTransaction,
  deleteTransaction,
  deleteTransfer,
  getRegisterSelection,
  getTransaction,
  getTransfer,
  listCategories,
  listPayees,
  listTags,
  listTemplates,
  setTransactionStatus,
  undoTransactionMerge,
  savePreferences,
  ApiError,
} from "../api/client";
import { askReconciled } from "../askReconciled";
import { sinceNow } from "../bankSyncNotice";
import { formatMinor, type MoneyFormat } from "../money";
import { useAmountParser } from "../useAmountParser";
import { type ConfirmOptions, useConfirm } from "../components/confirmContext";
import { BulkEditModal } from "../components/BulkEditModal";
import { type SendEdit, TransactionForm } from "../components/TransactionForm";
import { useHoldUpdateNotice } from "../components/updateNoticeHold";
import { useWallet } from "../wallet/WalletProvider";
import { useAuth } from "../auth/AuthProvider";
import { RegisterGoalsFigure } from "./goals/RegisterGoalsFigure";
import { RegisterAccountMenu } from "./RegisterAccountMenu";
import { RegisterBankRow } from "./RegisterBankRow";
import { RegisterFilters } from "./RegisterFilters";
import { RegisterPhoneList } from "./RegisterPhoneList";
import { RegisterSidePanel } from "./RegisterSidePanel";
import { RegisterTable } from "./RegisterTable";
import phoneClasses from "./RegisterPhone.module.css";
import { useBankLine } from "./useBankLine";
import { MergeRowsModal } from "./MergeRowsModal";
import { mergeBlock, type MergeRow } from "./mergeRows";
import { clearedFacets, registerChips } from "./registerChips";
import { noPanels, type PanelId, type RegisterPanels } from "./registerPanels";
import { RegisterToolbar } from "./RegisterToolbar";
import {
  accountsQuery,
  arrivesToAdd,
  arrivesToReconcile,
  currenciesQuery,
  filterParams,
  keepParam,
  goalsQuery,
  pagedCleared,
  reviewQuery,
  selectionRows,
  startAccount,
  useRegisterPages,
  type PagedLedger,
  type Picked,
} from "./registerPaging";
import {
  emptyFilters,
  filtersToParams,
  isActive,
  parseFilters,
  savedFilters,
  savedFiltersKey,
  withFilters,
} from "./registerFilterModel";
import { amountColor, attentionColor, errorColor, negativeOnlyColor } from "../amountTone";
import {
  ALL_BALANCES,
  pickBalances,
  type BalanceKey,
} from "../components/dashboard/overviewFigureModel";
import { arrival, useArrival, useCountUp, type Arrival } from "../motion";
import { BAND_INSET, BAND_PADDING, ROW_GAP, ROW_TYPE } from "./registerTheme";
import { notifyError } from "../notifyError";

// The three figures, and where each name and explanation live.
const BALANCE_LABEL: Record<BalanceKey, string> = {
  bank: "register.bank",
  today: "register.today",
  future: "register.future",
};
const BALANCE_HELP: Record<BalanceKey, string> = {
  bank: "register.bankHelp",
  today: "register.todayHelp",
  future: "register.futureHelp",
};

const noneChanged: Map<number, number> = new Map();
// The page's answer the ticks were last checked against, or the checks that have
// failed since, one after the other.
type TickCheck = { head?: RegisterWindow; failed: number; err?: unknown };
const notChecked: TickCheck = { failed: 0 };
const RECHECK_MS = 5_000;
const sameIds = (a: Map<number, number>, b: Map<number, number>) =>
  a.size === b.size && [...a.keys()].every((id) => b.has(id));

export function TransactionsPage() {
  const { t, i18n } = useTranslation();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const { currentWallet } = useWallet();
  const { user } = useAuth();
  const walletId = currentWallet?.id ?? 0;

  const accountsList = useQuery({ ...accountsQuery(walletId), enabled: walletId > 0 });
  const accounts = useMemo(() => accountsList.data ?? [], [accountsList.data]);
  // The header's line to the bank and its goals figure read these once the
  // account and its first page are in; asked for now, they come with the page
  // rather than after it (#849).
  useEffect(() => {
    if (walletId <= 0) return;
    void qc.prefetchQuery(reviewQuery(walletId));
    void qc.prefetchQuery(goalsQuery(walletId));
    void qc.prefetchQuery(currenciesQuery(walletId));
  }, [qc, walletId]);
  // Preselect the account named in ?account= (e.g. a deep link from global
  // search); otherwise fall back to the first account.
  const [accountId, setAccountId] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get("account"),
  );
  // A new entry from outside — a home-screen shortcut or shared text (#702) —
  // starts on the default account, as the overview's Add transaction does.
  const [arrivedToAdd] = useState(() => arrivesToAdd(new URLSearchParams(window.location.search)));
  // During render, so no query below ever fires for an account that is not there.
  const startOn = startAccount(
    accounts,
    accountId,
    arrivedToAdd,
    user?.preferences?.defaultAccountId,
  );
  if (startOn !== accountId) setAccountId(startOn);
  const account = accounts.find((a) => String(a.id) === accountId);
  // Its bank and what it has to review: under the header on a desktop, in the
  // header and More on a phone (#921).
  const bank = useBankLine(walletId, account?.id ?? 0);

  const payeesQuery = useQuery({
    queryKey: ["payees", walletId],
    queryFn: () => listPayees(walletId),
  });
  const categoriesQuery = useQuery({
    queryKey: ["categories", walletId],
    queryFn: () => listCategories(walletId),
  });
  const tagsQuery = useQuery({ queryKey: ["tags", walletId], queryFn: () => listTags(walletId) });
  const templatesQuery = useQuery({
    queryKey: ["templates", walletId],
    queryFn: () => listTemplates(walletId),
    enabled: walletId > 0,
  });
  const templates = useMemo(() => templatesQuery.data ?? [], [templatesQuery.data]);
  const invalidateTemplates = () =>
    void qc.invalidateQueries({ queryKey: ["templates", walletId] });

  // Filters live in the URL query string so they round-trip and are shareable,
  // and are mirrored to localStorage (per wallet) so leaving the page and coming
  // back restores them instead of resetting to empty.
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  // Set on an address the filters wrote, so it is never one step behind it.
  const typing = (useLocation().state as { typing?: boolean } | null)?.typing === true;
  // The address can name another account while the register is open: the other
  // side of a transfer, the browser's Back. During render, before a query asks
  // for the account it leaves.
  const linkedAccount = searchParams.get("account");
  const [followed, setFollowed] = useState(linkedAccount);
  if (linkedAccount !== followed) {
    setFollowed(linkedAccount);
    if (linkedAccount) setAccountId(linkedAccount);
  }
  // The address for an account, with its filters kept, on one of its rows or none.
  const addressOf = (current: URLSearchParams, id: string, row?: number) => {
    const next = new URLSearchParams(current);
    next.set("account", id);
    next.delete("reconcile");
    if (row == null) next.delete("txn");
    else next.set("txn", String(row));
    return next;
  };
  const pickAccount = (id: string) => {
    setAccountId(id);
    setSearchParams((current) => addressOf(current, id), { replace: true });
  };
  // On (re)mount, if the URL carries no filters (e.g. arrived via the sidebar,
  // not a deep link like ?unc=1), the last-used filters for this wallet come
  // back. They apply from the first render, before the effect below writes
  // them into the address, so the page never asks for the unfiltered rows
  // (prefetchRegister asked for the filtered ones already).
  const [restoring, setRestoring] = useState(true);
  const seed = useMemo(
    () => ({
      from: searchParams,
      saved: restoring && walletId > 0 ? savedFilters(searchParams, walletId) : null,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [restoring, walletId],
  );
  // Done once there is nothing to restore, or the address has changed (the
  // effect wrote the filters in, or the reader moved on).
  if (restoring && walletId > 0 && (!seed.saved || searchParams !== seed.from)) {
    setRestoring(false);
  }
  const filters = useMemo(() => parseFilters(seed.saved ?? searchParams), [seed, searchParams]);
  const filtersKey = savedFiltersKey(walletId);
  const setFilters = (f: typeof filters) => {
    const params = filtersToParams(f);
    setSearchParams((current) => withFilters(current, params), {
      replace: true,
      state: { typing: true },
    });
    try {
      localStorage.setItem(filtersKey, new URLSearchParams(params).toString());
    } catch {
      /* storage unavailable — URL still carries the filters this session */
    }
  };
  useEffect(() => {
    const saved = seed.saved;
    if (saved) setSearchParams((current) => withFilters(current, saved), { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed]);

  // The block above the ledger; the ledger fills the viewport down from its
  // bottom, so collapsing a section here hands its space to the ledger.
  const topRef = useRef<HTMLDivElement>(null);
  // The register comes in pages (#845): the server filters and sorts, and the
  // ledger reports the rows on screen so the pages under them are asked for.
  const [range, setRange] = useState({ start: 0, end: 0 });
  const onRange = useCallback(
    (start: number, end: number) =>
      setRange((r) => (r.start === start && r.end === end ? r : { start, end })),
    [],
  );
  // Reconcile mode. ?reconcile=1 opens the register in it: the accounts page's
  // ⋯ → Reconcile (#564). Once, when the account has loaded, below.
  const [reconcile, setReconcile] = useState(false);
  const reconcileLink = arrivesToReconcile(searchParams);
  const [reconcileLinked, setReconcileLinked] = useState(false);
  const reconciling = reconcile || (reconcileLink && !reconcileLinked);
  // "Show reconciled too": off at every start.
  const [showReconciled, setShowReconciled] = useState(false);
  // The rows open since the reconcile started whose status has changed, with the
  // status they had: they stay on screen until it ends.
  const [changed, setChanged] = useState<Map<number, number>>(noneChanged);
  const keep = [...changed].flatMap(([id, was]) =>
    (filters.status === null || was === filters.status) && (!filters.noFlags || was === 0)
      ? [id]
      : [],
  );
  const pages = useRegisterPages({
    walletId,
    accountId,
    filters,
    typing,
    // Only what is left to reconcile (#1001), from the first request on when
    // the link asks for it.
    reconciling: reconciling && !showReconciled,
    keep,
    sort: user?.preferences?.registerSort ?? null,
    range,
    enabled: walletId > 0 && !!accountId,
  });
  // The loaded rows, already filtered and sorted by the server.
  const rows = pages.rows;
  const summary = pages.summary;
  // What the selection knows of the rows it holds that are not loaded (#846):
  // read when they were picked, or from the server's list of every row.
  const [picks, setPicks] = useState<Map<number, Picked>>(() => new Map());
  // The selection itself, for multi-edit and reconcile.
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const { everyRow: askEveryRow } = pages;
  const everyRow = useCallback(async () => {
    try {
      const s = await askEveryRow();
      if (!s) return null;
      const known = selectionRows(s, Number(accountId));
      setPicks((p) => new Map([...p, ...known]));
      return s.ids;
    } catch (err) {
      notifyError(err);
      return null;
    }
  }, [askEveryRow, accountId]);
  const pagedLedger = useMemo<PagedLedger>(
    () => ({
      total: pages.total,
      index: pages.index,
      at: pages.at,
      marks: pages.marks,
      key: pages.key,
      onRange,
      everyRow,
      answered: pages.answered,
      positionOf: pages.positionOf,
    }),
    [
      pages.total,
      pages.index,
      pages.at,
      pages.marks,
      pages.key,
      onRange,
      everyRow,
      pages.answered,
      pages.positionOf,
    ],
  );

  // The row that was just saved, and for how long it stays marked. A saved
  // transaction lands wherever the date order puts it, which on a long register
  // is often nowhere near where the reader was looking.
  const [savedMark, setSavedMark] = useState<Arrival | null>(null);
  // ?txn= opens the register on one transaction: the schedules calendar sends a
  // registered bill here, where it is reconciled (#546).
  const landOn = Number(searchParams.get("txn")) || null;
  const arrived = useArrival(savedMark);

  // While reconciling, what is still open is read again whenever the rows are: a
  // row may be marked reconciled here, by the bank sync or on another device. It
  // stays on screen (`changed`), and what is known of the ticked rows follows, so
  // the cleared balance never counts one as both reconciled and ticked. All of it
  // is read without the reader's filters, which may hide a ticked row.
  const opened = useRef(new Map<number, number>());
  // The ticked rows not known to be reconciled, with their status.
  const ticks = useRef(new Map<number, number>());
  const recheckRun = useRef(0);
  const { head, readAt } = pages;
  const latestHead = useRef(head);
  const [check, setCheck] = useState(notChecked);
  const recheckTicks = useCallback(async () => {
    const run = ++recheckRun.current;
    const read = async (kept: number[]) =>
      selectionRows(
        await getRegisterSelection(
          walletId,
          Number(accountId),
          filterParams(emptyFilters, new Date(), true).toString() + keepParam(kept),
        ),
        Number(accountId),
      );
    try {
      let now = await read([]);
      // Ticked, but reconciled before the first check: the page had it open.
      for (const [id, was] of ticks.current)
        if (!opened.current.has(id)) opened.current.set(id, was);
      const gone = [...opened.current.keys()].filter((id) => !now.has(id));
      // Marked reconciled, or deleted: only the first are still there to read.
      if (gone.length > 0) now = await read(gone);
      if (run !== recheckRun.current) return;
      for (const [id, r] of now) if (!opened.current.has(id)) opened.current.set(id, r.status);
      const next = new Map(
        [...opened.current].filter(([id, was]) => now.has(id) && now.get(id)!.status !== was),
      );
      setChanged((c) => (sameIds(c, next) ? c : next));
      // A ticked row that was reconciled from the start is not among them.
      setPicks((p) => new Map([...p].map(([id, r]) => [id, now.get(id) ?? r])));
      setSelected((sel) => {
        const left = [...sel].filter((id) => now.has(id) || !opened.current.has(id));
        return left.length === sel.size ? sel : new Set(left);
      });
      setCheck({ head: latestHead.current, failed: 0 });
    } catch (err) {
      if (run === recheckRun.current) setCheck((c) => ({ failed: c.failed + 1, err }));
    }
  }, [walletId, accountId]);
  // Each reconcile starts from what is open then.
  useEffect(() => {
    recheckRun.current++;
    opened.current = new Map();
  }, [reconcile, accountId]);
  // Each answer that differs from the last one is a new `head`. Until its check
  // succeeds, every answer asks for it again, and so does a failure after a while.
  const checked = !!head && check.head === head;
  useEffect(() => {
    latestHead.current = head;
    if (reconcile && head && !checked) void recheckTicks();
  }, [reconcile, head, readAt, checked, recheckTicks]);
  useEffect(() => {
    if (check.failed === 0) return;
    if (check.failed === 1) notifyError(check.err);
    const again = setTimeout(() => void recheckTicks(), RECHECK_MS);
    return () => clearTimeout(again);
  }, [check, recheckTicks]);

  // The rows are read again once the page knows which to keep, in an effect so
  // that the requests carry them.
  const [refresh, setRefresh] = useState(0);
  const keepKey = keep.join();
  useEffect(() => {
    if (refresh > 0 || keepKey)
      void qc.invalidateQueries({ queryKey: ["register", walletId, accountId] });
  }, [qc, walletId, accountId, refresh, keepKey]);
  // Resolves once the rows are read again (in a reconcile, once the ticks are).
  const invalidate = (id?: number) => {
    const reread = reconcile
      ? recheckTicks().then(() => setRefresh((n) => n + 1))
      : qc.invalidateQueries({ queryKey: ["register", walletId, accountId] });
    void qc.invalidateQueries({ queryKey: ["accounts", walletId] });
    if (id != null) setSavedMark(arrival(id));
    return reread;
  };
  // A change can take a ticked row out of the list (a status filter), and its
  // copy stands in for it from then on: it takes what was saved. Only after the
  // rows are read again, or the old row would be copied back over it.
  const repick = (id: number, saved: Partial<Picked>) =>
    setPicks((p) => {
      const was = p.get(id);
      return was ? new Map(p).set(id, { ...was, ...saved }) : p;
    });
  // What the entry sheet saved is read back: it says only which row.
  const afterSave = async (id?: number) => {
    await invalidate(id);
    if (id == null || !picks.has(id)) return;
    try {
      const { status, amount } = await getTransaction(walletId, id);
      repick(id, { status, amount });
    } catch (err) {
      notifyError(err);
    }
  };
  const onError = (err: unknown) => notifyError(err);

  const balances = pickBalances(user?.preferences?.registerBalances);
  // Known on the first render, so a phone never mounts the desktop's ledger
  // for a frame.
  const phone = useMediaQuery("(max-width: 47.99em)", false, { getInitialValueInEffect: false });
  // On the phone the account's bank sits under its name.
  const bankLine =
    phone && bank.connection
      ? `${bank.connection.name || t("banksync.unnamed")} · ${
          bank.connection.lastSyncedAt
            ? sinceNow(bank.connection.lastSyncedAt, i18n.language)
            : t("banksync.neverSynced")
        }`
      : "";
  // The bank line fits beside the account in the bar from 1440px (#811);
  // narrower, it takes its own row under the bar, as on a phone.
  const bankBeside = useMediaQuery("(min-width: 90em)") ?? false;
  // Filters and columns open beside the ledger. On a desktop both can be open,
  // one above the other (#535); on a phone each is a sheet, so one at a time.
  const [panels, setPanels] = useState<RegisterPanels>(noPanels);
  const togglePanel = (id: PanelId) =>
    setPanels((p) => (phone ? { ...noPanels, [id]: !p[id] } : { ...p, [id]: !p[id] }));
  // The phone's Search opens the filters on their search field (#921).
  const [findFirst, setFindFirst] = useState(false);
  // The filters hide every row: the server says so, and only once it has
  // answered these filters.
  const filteredOut = pages.answered && pages.total === 0 && isActive(filters);
  // Nothing left to tick off, and no filter of the reader's in the way (#1001).
  const allReconciled =
    reconcile && !showReconciled && pages.answered && pages.total === 0 && !isActive(filters);
  const nothingLeft = <EmptyState message={t("reconcile.nothingLeft")} />;
  const noMatch = (
    <EmptyState
      message={t("filters.noMatch")}
      action={
        <Button variant="default" onClick={() => setFilters(emptyFilters)}>
          {t("filters.clear")}
        </Button>
      }
    />
  );

  // "N" starts a new transaction. A ledger is somewhere people type, so the
  // shortcut stands down whenever a field, a menu or the sheet already has the
  // keyboard — otherwise typing "n" into a memo would open a second form.
  useHotkeys([["n", () => !formOpened && !reconcile && form.open()]]);

  const [formOpened, form] = useDisclosure(false);

  const [editing, setEditing] = useState<Transaction | null>(null);
  const [duplicating, setDuplicating] = useState<Transaction | null>(null);

  // ?new=1 opens the entry sheet on arrival, so the overview's "Add
  // transaction" can hand the reader straight to it rather than growing a
  // second entry form of its own — entering a transaction is work you do beside
  // the ledger, which is the whole argument for the sheet.
  //
  // The parameter is read, not copied into state: an effect that mirrors the
  // URL into a flag has two sources of truth and renders twice to reconcile
  // them.
  //
  // ?kind= presets the sign (the home-screen shortcuts), and text shared from
  // another app arrives as ?title=&text=&url= (the manifest's share target),
  // which opens the sheet too (#702).
  const shared = ["title", "text", "url"]
    .map((k) => searchParams.get(k)?.trim() ?? "")
    .filter(Boolean)
    .join("\n");
  const kind = searchParams.get("kind");
  const openNew = searchParams.get("new") === "1" || shared !== "";
  const clearNew = () => {
    if (!openNew) return;
    const next = new URLSearchParams(searchParams);
    for (const k of ["new", "kind", "title", "text", "url"]) next.delete(k);
    setSearchParams(next, { replace: true });
  };
  const [editingTransferId, setEditingTransferId] = useState<number | null>(null);
  const [duplicatingTransferId, setDuplicatingTransferId] = useState<number | null>(null);

  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  // The phone's Select rows (#921): a tap picks a row rather than opening it.
  const [selectMode, setSelectMode] = useState(false);
  // Picking rows on a phone: Select rows, the reconcile, or rows already picked.
  const selecting = reconcile || selectMode || selected.size > 0;
  // The new-version notice would cover the bar at the foot (#784): it waits
  // while the bar is there. A phone shows the selection bar, or the reconcile
  // panel, while picking rows; a desktop shows the selection bar for picked
  // rows outside reconcile, its reconcile panel being above the ledger.
  useHoldUpdateNotice(!!account && (phone ? selecting : !reconcile && selected.size > 0));
  // Switching account resets transient selection/reconcile state, during render:
  // a selection carried into another account's register is a selection of rows
  // that are no longer on screen.
  const [selectionFor, setSelectionFor] = useState(accountId);
  if (accountId !== selectionFor) {
    setSelectionFor(accountId);
    setSelected(new Set());
    setPicks(new Map());
    setReconcile(false);
    setShowReconciled(false);
    setChanged(noneChanged);
    setCheck(notChecked);
    setSelectMode(false);
  }
  // After the reset above, which would end it.
  if (reconcileLink && !reconcileLinked && account) {
    setReconcileLinked(true);
    setReconcile(true);
  }
  // A selected row that is loaded is kept as it is now, for when it scrolls
  // away: picked, edited or ticked, the copy follows it.
  const loadedById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const stalePicks = rows.filter((r) => selected.has(r.id) && picks.get(r.id) !== r);
  if (stalePicks.length > 0)
    setPicks((p) => new Map([...p, ...stalePicks.map((r) => [r.id, r] as const)]));
  // A row unselected drops what was kept of it.
  const forget = (ids: number[]) =>
    setPicks((p) => {
      const next = new Map(p);
      ids.forEach((id) => next.delete(id));
      return next;
    });
  // The ticks stay as they are while they are saved. `opened` is a new one for
  // each account and each reconcile, so it tells whether that is still the one on
  // screen; a ref, as a Shift range may be ticked long after the click.
  const saving = useRef<Map<number, number> | null>(null);
  const toggleSelect = (id: number) => {
    if (saving.current === opened.current) return;
    if (selected.has(id)) forget([id]);
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleAll = (ids: number[], on: boolean) => {
    if (saving.current === opened.current) return;
    if (!on) forget(ids);
    setSelected((s) => {
      const next = new Set(s);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
      return next;
    });
  };
  const clearSelection = () => {
    setSelected(new Set());
    setPicks(new Map());
  };
  // The two rows being merged (#786), from two selected rows only (#886).
  const [merging, setMerging] = useState<[MergeRow, MergeRow] | null>(null);

  // What the current filter is keeping off the top of the ledger, counted by
  // the server over the whole account: a filtered register whose newest line
  // is weeks old looks like the balance has drifted, and it hasn't.
  // Rows only the reconcile hides are not in it.
  const hiddenNewer = pages.hiddenNewer;

  // The selected rows, as much as the selection needs of each (#846). A
  // selected row may not be loaded: what was read of it stands in, and a
  // loaded row is always taken as it is now.
  const picked = useMemo<Picked[]>(
    () =>
      [...selected].flatMap((id) => {
        const r = loadedById.get(id) ?? picks.get(id);
        return r ? [r] : [];
      }),
    [loadedById, picks, selected],
  );
  useEffect(() => {
    ticks.current = new Map(
      [...selected].flatMap((id) => {
        const r = loadedById.get(id) ?? picks.get(id);
        return r && r.status !== 2 ? [[id, r.status] as const] : [];
      }),
    );
  }, [loadedById, picks, selected]);
  // Sum of the selected register rows (net, plus inflow/outflow split) so the
  // bulk bar can show a subtotal of the current selection (HomeBank-style).
  const selectionTotals = useMemo(() => {
    let total = 0;
    let inflow = 0;
    let outflow = 0;
    for (const r of picked) {
      total += r.amount;
      if (r.amount >= 0) inflow += r.amount;
      else outflow += r.amount;
    }
    return { total, inflow, outflow };
  }, [picked]);

  // Null: the reader was asked about reconciled rows and said no. The page did
  // not know of them, so its rows are read again.
  const remove = useMutation({
    mutationFn: ({ row, known }: { row: RegisterRow; known: number }) =>
      askReconciled(
        (n) =>
          row.transferId != null
            ? deleteTransfer(walletId, row.transferId, n)
            : deleteTransaction(walletId, row.id, n),
        (found) => confirm(deleteQuestion(row, found)),
        known,
      ),
    onSuccess: () => invalidate(),
    onError,
  });
  const toggleStatus = useMutation({
    mutationFn: (v: { id: number; status: number; known: number }) =>
      askReconciled(
        (n) => setTransactionStatus(walletId, v.id, v.status, n),
        () => askUnlock("reconcile.lockedUnreconcile"),
        v.known,
      ),
    onSuccess: async (res, v) => {
      await invalidate();
      if (res !== null) repick(v.id, { status: v.status });
    },
    onError,
  });
  const bulk = useMutation({
    mutationFn: (v: { ids: number[]; field: BulkField; value: number | null }) =>
      askReconciled(
        (n) => bulkEditTransactions(walletId, v.ids, v.field, v.value, n),
        (found) => askBulk(found, v.field === "status"),
      ),
    onMutate: () => (saving.current = opened.current),
    onSuccess: (res, _v, of) => {
      invalidate();
      if (!res) return;
      // As on a desktop, a bulk change ends the picking: Select rows too.
      if (of === opened.current) {
        clearSelection();
        setSelectMode(false);
        setBulkEditOpen(false);
      }
      notifications.show({ color: "green", message: t("bulk.done", { count: res.updated }) });
    },
    onError: (err) => {
      onError(err);
      if (reconcile) void recheckTicks();
    },
    onSettled: () => {
      saving.current = null;
    },
  });
  const bulkDelete = useMutation({
    mutationFn: (v: { ids: number[]; known: number }) =>
      askReconciled(
        (n) => bulkDeleteTransactions(walletId, v.ids, n),
        (found) => confirm(bulkDeleteQuestion(v.ids.length, found)),
        v.known,
      ),
    onSuccess: (res) => {
      invalidate();
      if (!res) return;
      clearSelection();
      setSelectMode(false);
      notifications.show({ color: "green", message: t("bulk.deleted", { count: res.deleted }) });
    },
    onError,
  });
  const bulkTags = useMutation({
    mutationFn: (v: { ids: number[]; tags: string[]; replace: boolean }) =>
      askReconciled(
        (n) => bulkTagTransactions(walletId, v.ids, v.tags, v.replace, n),
        (found) => askBulk(found),
      ),
    onSuccess: (res) => {
      invalidate();
      if (!res) return;
      void qc.invalidateQueries({ queryKey: ["tags", walletId] });
      clearSelection();
      setSelectMode(false);
      setBulkEditOpen(false);
      notifications.show({ color: "green", message: t("bulk.done", { count: res.updated }) });
    },
    onError,
  });
  // Two rows selected, and only two, both known (#886): a third whose row has
  // not arrived yet must not leave an arbitrary pair to merge.
  const canMerge = selected.size === 2 && picked.length === 2;
  const mergeWhy = canMerge ? mergeBlock(picked) : null;
  // The rows the merge dialog opens on (#847): a selected row that was never
  // loaded (picked from the server's list of every row) is read whole, with
  // the names the register would give it.
  const openMerge = async () => {
    if (selected.size !== 2) return;
    const whole = (r: Picked | undefined): r is RegisterRow => r != null && "runningBalance" in r;
    try {
      // The names, waited for when the lists have not arrived yet.
      const [payees, categories] = await Promise.all([
        payeesQuery.data ?? payeesQuery.refetch().then((q) => q.data),
        categoriesQuery.data ?? categoriesQuery.refetch().then((q) => q.data),
      ]);
      // As the register's: a name that is not there is absent, not empty.
      const named = (t: Transaction): MergeRow => ({
        ...t,
        payeeName: payees?.find((p) => p.id === t.payeeId)?.name,
        categoryName: categories?.find((c) => c.id === t.categoryId)?.name,
      });
      const [a, b] = await Promise.all(
        [...selected].map(async (id): Promise<MergeRow> => {
          const r = loadedById.get(id) ?? picks.get(id);
          return whole(r) ? r : named(await getTransaction(walletId, id));
        }),
      );
      setMerging([a, b]);
    } catch (err) {
      notifyError(err);
    }
  };
  const refreshMerged = () => {
    invalidate();
    for (const key of ["review", "dashboard"])
      void qc.invalidateQueries({ queryKey: [key, walletId] });
  };
  const undoMerge = useMutation({
    mutationFn: (token: string) => undoTransactionMerge(walletId, token),
    onSuccess: () => {
      refreshMerged();
      notifications.show({ color: "green", message: t("merge.undone") });
    },
    onError: (err) => {
      // The kept row changed since, or a later merge took this one's place.
      const why = err instanceof ApiError ? UNDO_REFUSED[err.code ?? ""] : undefined;
      if (why) notifications.show({ color: "red", message: t(why) });
      else notifyError(err);
    },
  });
  // Undo puts back the last merge only, so an older toast's Undo goes.
  const mergeToast = useRef("");
  const merged = (token: string, keptId: number, kept: string) => {
    setMerging(null);
    clearSelection();
    setSelectMode(false);
    refreshMerged();
    // The row that stays is marked, and the ledger brings it into view.
    invalidate(keptId);
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set("txn", String(keptId));
        return next;
      },
      { replace: true },
    );
    notifications.hide(mergeToast.current);
    const id = (mergeToast.current = `merge-${Date.now()}`);
    notifications.show({
      id,
      color: "green",
      autoClose: 10000,
      closeButtonProps: { "aria-label": t("common.close") },
      message: (
        <Group justify="space-between" wrap="nowrap" gap="sm">
          <Text fz="sm">{t("merge.done", { row: kept })}</Text>
          <Button
            size="compact-sm"
            variant="subtle"
            // The message wraps; the action keeps its whole label.
            style={{ flexShrink: 0 }}
            onClick={() => {
              notifications.hide(id);
              undoMerge.mutate(token);
            }}
          >
            {t("merge.undoMerge")}
          </Button>
        </Group>
      ),
    });
  };

  // Before a question that is asked in any case, and before an edit is typed:
  // what the change would touch, so that one question says it all. The page
  // cannot know: the other side of a transfer is in another account, and a row
  // may be reconciled since it was read. Undefined when it could not be asked.
  const countTouched = (ids: number[]) =>
    countReconciled(walletId, ids).catch((err: unknown) => void onError(err));
  // The sides of transfers in accounts that are not on screen.
  const elsewhere = (found: ReconciledCount) => found.accounts.filter((a) => a.id !== account?.id);
  // How many of the selected rows are reconciled, in a sentence or two; nothing
  // when none is.
  const lockedSelected = (found: ReconciledCount) => {
    const others = elsewhere(found);
    const there = others.reduce((n, a) => n + a.count, 0);
    const here = found.count - there;
    return [
      here > 0 && t("reconcile.selectedLocked", { count: here }),
      there > 0 &&
        t("reconcile.selectedOtherSide", {
          count: there,
          accounts: others.map((a) => a.name).join(", "),
        }),
    ]
      .filter(Boolean)
      .join(" ");
  };
  const askBulk = (found: ReconciledCount, status = false) =>
    confirm({
      title: t("reconcile.lockedBulkTitle"),
      body: `${lockedSelected(found)} ${t(status ? "reconcile.lockedBulkStatus" : "reconcile.lockedBulk")}`,
      confirmLabel: t("reconcile.lockedEditAction"),
      // A held or doubled Enter must not answer it unseen.
      careful: true,
    });

  const bulkDeleteQuestion = (count: number, found: ReconciledCount): ConfirmOptions => ({
    title: t("bulk.confirmDeleteTitle", { count }),
    body: [t("bulk.confirmDeleteBody"), lockedSelected(found)].filter(Boolean).join("\n"),
    confirmLabel: t("bulk.confirmDeleteAction"),
    cancelLabel: t("bulk.confirmDeleteKeep", { count }),
    danger: true,
  });
  const deleteSelected = async () => {
    const ids = [...selected];
    if (ids.length === 0) return;
    const found = await countTouched(ids);
    if (found && (await confirm(bulkDeleteQuestion(ids.length, found))))
      bulkDelete.mutate({ ids, known: found.count });
  };

  // Reconciled rows are locked: editing, deleting or unreconciling one asks
  // first. An edit keeps the row reconciled unless its status is changed.
  const RECONCILED = 2;
  const askUnlock = (body: "reconcile.lockedEdit" | "reconcile.lockedUnreconcile") =>
    confirm({
      title: t("reconcile.lockedEditTitle"),
      body: t(body),
      confirmLabel: t("reconcile.lockedEditAction"),
      careful: true,
    });
  // Which side of a transfer is reconciled: this row, the other one, or both.
  const lockedRow = (what: "Edit" | "Delete", found: ReconciledCount) => {
    const [other] = elsewhere(found);
    const side = !other ? "" : found.count > 1 ? "Both" : "Other";
    return t(`reconcile.locked${what}${side}`, { account: other?.name });
  };
  const askEdit = (found: ReconciledCount) =>
    confirm({
      title: t("reconcile.lockedEditTitle"),
      body: lockedRow("Edit", found),
      confirmLabel: t("reconcile.lockedEditAction"),
      careful: true,
    });
  // How many reconciled rows the edit in the sheet was opened on.
  const [knownEdit, setKnownEdit] = useState(0);
  const sendEdit: SendEdit = async (edit, unreconciles) => {
    const saved = await askReconciled(
      edit,
      (found) => (unreconciles ? askUnlock("reconcile.lockedUnreconcile") : askEdit(found)),
      knownEdit,
    );
    if (saved === null) invalidate();
    return saved;
  };
  // The badge, C and R and the row's menu all come here.
  const changeStatus = async (row: RegisterRow, status: number) => {
    const locked = row.status === RECONCILED && status !== RECONCILED;
    if (locked && !(await askUnlock("reconcile.lockedUnreconcile"))) return;
    toggleStatus.mutate({ id: row.id, status, known: locked ? 1 : 0 });
  };
  const editRow = async (row: RegisterRow) => {
    // A transfer opens the same panel, on Transfer. Its edit changes both sides.
    if (row.transferId != null) {
      const found = await countTouched([row.id]);
      if (!found || (found.count > 0 && !(await askEdit(found)))) return;
      setKnownEdit(found.count);
      setEditing(null);
      setDuplicating(null);
      setDuplicatingTransferId(null);
      setEditingTransferId(row.transferId);
      form.open();
    } else {
      // Read first: the row may have been reconciled since it was listed.
      const full = await loadWhole(row);
      if (!full) return;
      if (full.status !== row.status) invalidate();
      const locked = full.status === RECONCILED;
      if (locked && !(await askUnlock("reconcile.lockedEdit"))) return;
      setKnownEdit(locked ? 1 : 0);
      setDuplicating(null);
      setEditingTransferId(null);
      setDuplicatingTransferId(null);
      setEditing(full);
      form.open();
    }
  };
  // Duplicate: open the entry form pre-filled from the row as a NEW
  // transaction, or as a new transfer.
  const duplicateRow = async (row: RegisterRow) => {
    if (row.transferId != null) {
      setEditing(null);
      setDuplicating(null);
      setEditingTransferId(null);
      setDuplicatingTransferId(row.transferId);
      form.open();
      return;
    }
    const full = await loadWhole(row);
    if (!full) return;
    setEditing(null);
    setEditingTransferId(null);
    setDuplicatingTransferId(null);
    setDuplicating(full);
    form.open();
  };
  // Where the reader is, for an answer that comes late: null once they left.
  const here = useRef<string | null>(null);
  useEffect(() => {
    here.current = `${walletId}|${accountId}|${reconciling}`;
    return () => {
      here.current = null;
    };
  }, [walletId, accountId, reconciling]);
  // From one entry of a transfer to the other. No filters there, which could
  // hide it. The address left behind names this account, row and filters, so
  // the browser's Back returns to them.
  const goToOtherSide = async (row: RegisterRow) => {
    if (row.transferId == null) return;
    const from = here.current;
    try {
      const tr = await getTransfer(walletId, row.transferId);
      if (here.current !== from) return;
      const [toAccount, toRow] =
        tr.txnFromId === row.id ? [tr.toAccountId, tr.txnToId] : [tr.fromAccountId, tr.txnFromId];
      setSearchParams((current) => addressOf(current, String(row.accountId), row.id), {
        replace: true,
      });
      navigate(`/transactions?account=${toAccount}&txn=${toRow}`);
    } catch (err) {
      if (here.current === from) notifyError(err);
    }
  };
  // A register row is not the whole transaction: the list leaves out its
  // splits and tags. The sheet saves everything it holds, so seeded from the row
  // alone it would save a split with no lines and no tags — deleting both. It
  // opens on the whole record, or not at all.
  const loadWhole = async (row: RegisterRow): Promise<RegisterRow | null> => {
    try {
      return { ...row, ...(await getTransaction(walletId, row.id)) };
    } catch (err) {
      notifyError(err);
      return null;
    }
  };
  const deleteQuestion = (row: RegisterRow, found: ReconciledCount): ConfirmOptions => {
    // A transfer is two rows; deleting it removes both, which is the part
    // people do not expect.
    const what = row.transferId != null ? "transfers" : "transactions";
    const body = t(`${what}.confirmDeleteBody`);
    return found.count > 0
      ? {
          title: t("reconcile.lockedDeleteTitle"),
          body: `${body}\n${lockedRow("Delete", found)}`,
          confirmLabel: t("reconcile.lockedDeleteAction"),
          danger: true,
        }
      : {
          title: t(`${what}.confirmDeleteTitle`),
          body,
          confirmLabel: t(`${what}.confirmDeleteAction`),
          danger: true,
        };
  };
  const deleteRow = async (row: RegisterRow) => {
    const found = await countTouched([row.id]);
    if (found && (await confirm(deleteQuestion(row, found))))
      remove.mutate({ row, known: found.count });
  };

  const saveTemplateFromRow = useMutation({
    mutationFn: (v: { id: number; name: string }) =>
      createTemplateFromTransaction(walletId, v.id, v.name),
    onSuccess: () => {
      invalidateTemplates();
      notifications.show({ color: "green", message: t("templates.saved") });
    },
    onError,
  });
  const templateFromRow = (row: RegisterRow) => {
    const name = window.prompt(t("templates.namePrompt"));
    if (name && name.trim()) saveTemplateFromRow.mutate({ id: row.id, name: name.trim() });
  };

  if (!currentWallet) return null;
  const fmt = account
    ? {
        fracDigits: account.currencyFracDigits,
        decimalChar: account.currencyDecimalChar,
        groupChar: account.currencyGroupChar,
        symbol: account.currencySymbol,
        symbolPrefix: account.currencySymbolPrefix,
      }
    : { fracDigits: 2, decimalChar: ".", groupChar: ",", symbol: "", symbolPrefix: false };
  // The header's actions, also the phone's bottom bar's (#825).
  const addTransaction = () => {
    setDuplicating(null);
    setEditing(null);
    setEditingTransferId(null);
    setDuplicatingTransferId(null);
    form.open();
  };
  const endReconcile = () => {
    setReconcile(false);
    setShowReconciled(false);
    setChanged(noneChanged);
    setCheck(notChecked);
  };
  const startReconcile = () => {
    // Finishing: it ends by itself once the rows are marked.
    if (reconcile && bulk.isPending) return;
    clearSelection();
    // Reconciling picks its own rows: Select rows ends with it.
    setSelectMode(false);
    // On a phone no sheet stays open over the reconcile bar.
    if (phone) setPanels(noPanels);
    if (reconcile) endReconcile();
    else setReconcile(true);
  };

  // The register's own order, by date: the phone groups its rows by day.
  const sort = user?.preferences?.registerSort;
  const byDate = !sort || sort.id === "date";
  // A phone's chips name what they keep (#921): "Groceries", not "Category".
  const cats = categoriesQuery.data ?? [];
  const chips = registerChips(filters, setFilters, t, {
    payee: (id) => payeesQuery.data?.find((p) => p.id === id)?.name,
    category: (id) => {
      const c = cats.find((x) => x.id === id);
      const parent = c?.parentId ? cats.find((x) => x.id === c.parentId) : undefined;
      return c && (parent ? `${parent.name} › ${c.name}` : c.name);
    },
    status: (st) => t(`status.${st}`),
    amount: (minor) => formatMinor(minor, fmt),
  });
  const shownColumn = (id: string) => user?.preferences?.registerColumns?.[id] ?? true;
  const endSelecting = () => {
    clearSelection();
    setSelectMode(false);
  };
  const bulkBar = (
    <BulkBar
      count={selected.size}
      total={selectionTotals.total}
      fmt={fmt}
      onEdit={() => setBulkEditOpen(true)}
      onDelete={deleteSelected}
      onClear={phone ? endSelecting : clearSelection}
      onMerge={canMerge ? () => void openMerge() : undefined}
      mergeLabel={t("merge.action")}
      mergeWhy={
        mergeWhy ? t(mergeWhy === "accounts" ? "merge.why.accounts" : "merge.why.kind") : undefined
      }
    />
  );
  // The ticked rows still to mark: with the reconciled ones on screen, one of
  // them can be ticked too.
  const toFinish = [...selected].filter(
    (id) => (loadedById.get(id) ?? picks.get(id))?.status !== 2,
  );
  const reconcilePanel = account && (
    <ReconcilePanel
      account={account}
      count={toFinish.length}
      showReconciled={showReconciled}
      onShowReconciled={setShowReconciled}
      busy={bulk.isPending}
      waiting={!checked}
      // The rows are a few pages (#846): the server's reconciled total
      // plus the ticked rows not reconciled yet.
      cleared={pagedCleared(picked, summary?.reconciled ?? account.initialBalance)}
      fmt={fmt}
      onFinish={() => {
        // Nothing on screen changes until the rows are marked: if that fails,
        // the reconcile goes on with its ticks.
        const of = opened.current;
        bulk.mutate(
          { ids: toFinish, field: "status", value: 2 },
          {
            onSuccess: () => {
              if (of === opened.current) endReconcile();
              void qc.invalidateQueries({ queryKey: ["register", walletId, accountId] });
            },
          },
        );
      }}
      onCancel={() => {
        clearSelection();
        endReconcile();
      }}
    />
  );

  return (
    <Stack gap={phone ? 0 : undefined} className={phone ? phoneClasses.bleed : undefined}>
      <Stack ref={topRef} gap={phone ? 0 : "md"}>
        {/* The account is the title. The register is about one account, so
            naming the page "Transactions" and putting the account in a control
            beside it says the wrong thing twice; switching stays one click,
            because the title is the switch. */}
        <PageHeader
          tour="register"
          bar={{
            main: {
              label: t("transactions.add"),
              short: t("transactions.addShort"),
              icon: IconPlus,
              disabled: !account,
              onClick: addTransaction,
            },
            // The toolbar holding the search and the filters is not there while
            // reconciling, so neither are its slots.
            search: !account
              ? undefined
              : reconcile
                ? null
                : {
                    label: t("register.search"),
                    short: t("search.short"),
                    icon: IconSearch,
                    // The search field is the filters' own on a phone (#921).
                    onClick: () => {
                      setFindFirst(true);
                      setPanels({ ...noPanels, filters: true });
                    },
                  },
            filters:
              account && !reconcile
                ? {
                    label: t("filters.section"),
                    icon: IconFilter,
                    count: registerChips(filters, setFilters, t).length,
                    open: panels.filters,
                    onClick: () => {
                      setFindFirst(false);
                      togglePanel("filters");
                    },
                  }
                : null,
            more: [
              // The header's ⋯ these rows replace is the tour's "more" step.
              {
                label: t("register.import"),
                hint: t("register.importHint"),
                icon: IconUpload,
                to: "/settings/wallet/import",
                tour: "register-more",
              },
              bank.connection && {
                label: t("banksync.syncNow"),
                hint: `${bank.connection.name || t("banksync.unnamed")} · ${
                  bank.connection.lastSyncedAt
                    ? sinceNow(bank.connection.lastSyncedAt, i18n.language)
                    : t("banksync.neverSynced")
                }`,
                icon: IconRefresh,
                disabled: bank.sync.isPending,
                onClick: () => bank.sync.mutate(),
              },
              {
                label: t("reconcile.start"),
                hint: t("register.reconcileHint"),
                icon: IconChecklist,
                disabled: !account,
                onClick: startReconcile,
              },
              {
                label: t("register.columns"),
                hint: t("register.columnsLine"),
                icon: IconColumns3,
                disabled: !account,
                onClick: () => togglePanel("columns"),
              },
              {
                label: t("register.selectRows"),
                hint: t("register.selectRowsHint"),
                icon: IconSquareCheck,
                disabled: !account || reconcile,
                onClick: () => setSelectMode(true),
              },
            ],
          }}
          // On a wide screen the account's bank sits beside its name, where
          // the row it used to take under the header goes back to the ledger
          // (#535).
          beside={
            phone ? (
              // On a phone what the account has to review sits in the bar,
              // beside its name (#921).
              account && bank.toReview > 0 ? (
                <UnstyledButton
                  component={Link}
                  to={`/review?account=${account.id}&from=${account.id}`}
                  className={phoneClasses.review}
                >
                  {t("register.toReview", { count: bank.toReview })}
                </UnstyledButton>
              ) : undefined
            ) : account && bankBeside ? (
              <RegisterBankRow walletId={walletId} accountId={account.id} inline />
            ) : undefined
          }
          title={
            <RegisterAccountMenu
              accounts={accounts}
              accountId={accountId}
              onPick={pickAccount}
              phone={phone}
              bankLine={bankLine}
            />
          }
          actions={
            <>
              {/* Reconciling and transferring are workflows, not
                  the headline actions of the page; they keep their own menu so
                  the two that matter stay the two you see. */}
              <Menu position="bottom-end" withinPortal>
                <Menu.Target>
                  <TopBarMenuButton label={t("register.moreActions")} data-tour="register-more" />
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item
                    leftSection={<IconChecklist size={16} />}
                    disabled={!account}
                    onClick={startReconcile}
                  >
                    {t("reconcile.start")}
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
              <Button component={Link} to="/settings/wallet/import" variant="default">
                {t("register.import")}
              </Button>
            </>
          }
          main={
            <Button
              leftSection={<IconPlus size={16} />}
              disabled={!account}
              onClick={addTransaction}
            >
              <ShortLabel long={t("transactions.add")} short={t("transactions.addShort")} />
            </Button>
          }
        />

        {accounts.length === 0 && (
          <EmptyState
            icon={IconWallet}
            message={t("transactions.noAccounts")}
            hint={t("transactions.noAccountsHint")}
            action={
              <Button component={Link} to="/accounts">
                {t("accounts.add")}
              </Button>
            }
          />
        )}

        {/* The same three figures the overview offers, and the same choice of
            which to show: "how much have I got" is one question asked in two
            places, so it should not have two answers. */}
        {/* The account's bank and what it has to review, when it has
            either (#504, #505). */}
        {account && !bankBeside && !phone && (
          <RegisterBankRow walletId={walletId} accountId={account.id} />
        )}

        {/* On one line whatever the screen: when the three do not fit a
            phone, they step through a strip one figure high (#503). */}
        {account && summary && !phone && (
          <FigureStrip gap={32} align="flex-end" label={t("register.balances")}>
            {balances.map((key, i) => (
              <BalanceFigure
                key={key}
                label={t(BALANCE_LABEL[key])}
                help={t(BALANCE_HELP[key])}
                value={summary[key]}
                fmt={fmt}
                lead={i === 0}
              />
            ))}
            <RegisterGoalsFigure walletId={walletId} account={account} />
          </FigureStrip>
        )}
        {/* On a phone, the three balances in equal thirds on a card, as the
            mockup's, whatever the desktop's choice (#921); a figure that does
            not fit still steps through the strip (#503). */}
        {account && summary && phone && (
          <div className={phoneClasses.balances}>
            <FigureStrip gap={0} align="stretch" label={t("register.balances")}>
              {ALL_BALANCES.map((key) => (
                <PhoneBalance
                  key={key}
                  label={t(BALANCE_LABEL[key])}
                  value={summary[key]}
                  fmt={fmt}
                />
              ))}
              <RegisterGoalsFigure
                walletId={walletId}
                account={account}
                className={phoneClasses.balance}
              />
            </FigureStrip>
          </div>
        )}
        {/* The filters that are on, each removing itself. */}
        {account && phone && chips.length > 0 && (
          <div className={phoneClasses.chips} data-testid="filter-chips">
            {chips.map((c) => (
              <UnstyledButton
                key={c.id}
                className={phoneClasses.chip}
                aria-label={t("filters.chip.remove", { name: c.label })}
                onClick={c.onRemove}
              >
                {c.label}
                <IconX size={14} stroke={2} aria-hidden />
              </UnstyledButton>
            ))}
          </div>
        )}

        {reconcile && !phone && reconcilePanel}

        {account && !reconcile && !phone && (
          <RegisterToolbar
            filters={filters}
            onFilters={setFilters}
            panels={panels}
            onTogglePanel={togglePanel}
          />
        )}

        {/* Every row is there, the filters are hiding them: say that, and
            offer the way back, rather than calling the account empty. On a
            desktop the message takes the ledger's place, beside the panel. */}
        {account && phone && filteredOut && noMatch}
        {/* An account with nothing in it yet: on a desktop its first ledger
            row is how a transaction gets in, a phone has no such row. */}
        {account && phone && allReconciled && nothingLeft}
        {account &&
          phone &&
          !reconcile &&
          pages.answered &&
          pages.total === 0 &&
          !isActive(filters) && (
            <EmptyState
              message={t("transactions.empty")}
              action={
                <Button leftSection={<IconPlus size={16} />} h={44} onClick={addTransaction}>
                  {t("transactions.add")}
                </Button>
              }
            />
          )}
      </Stack>

      {/* Rendered even when the account is empty: the first row of the ledger
          is how a transaction gets into it. */}
      {account && !phone && (
        <RegisterTable
          rows={rows}
          paged={pagedLedger}
          accounts={accounts}
          fmt={fmt}
          selected={selected}
          onToggleSelect={toggleSelect}
          onToggleAll={toggleAll}
          onEdit={editRow}
          onDuplicate={duplicateRow}
          onOtherSide={reconciling ? undefined : goToOtherSide}
          onDelete={deleteRow}
          onToggleStatus={changeStatus}
          reconciling={reconciling}
          onSaveTemplate={templateFromRow}
          onBulkMerge={canMerge && !mergeWhy ? () => void openMerge() : undefined}
          onBulkEdit={() => setBulkEditOpen(true)}
          onBulkDelete={deleteSelected}
          panels={panels}
          onTogglePanel={togglePanel}
          empty={filteredOut ? noMatch : allReconciled ? nothingLeft : undefined}
          notice={
            hiddenNewer > 0 ? (
              <HiddenNotice count={hiddenNewer} onShow={() => setFilters(emptyFilters)} />
            ) : undefined
          }
          arrivedId={arrived}
          landOnId={landOn}
          bulkBar={!reconcile && selected.size > 0 ? bulkBar : undefined}
          onNew={
            reconcile
              ? undefined
              : () => {
                  setDuplicating(null);
                  setEditing(null);
                  form.open();
                }
          }
          filtersPanel={
            <Stack gap="sm">
              {/* The toolbar keeps only the count (#502, #535): the chips
                  that say which filters are on head the panel. */}
              <FilterChips
                chips={registerChips(filters, setFilters, t)}
                onClear={() => setFilters(clearedFacets(filters))}
              />
              <RegisterFilters
                stacked
                filters={filters}
                onChange={setFilters}
                payees={payeesQuery.data ?? []}
                categories={categoriesQuery.data ?? []}
                tags={tagsQuery.data ?? []}
                fmt={fmt}
              />
            </Stack>
          }
          fillRef={topRef}
        />
      )}

      {account && phone && (
        <RegisterPhoneList
          rows={rows}
          paged={pagedLedger}
          accounts={accounts}
          fmt={fmt}
          grouped={byDate}
          aboveRef={topRef}
          selecting={selecting}
          selected={selected}
          onToggleSelect={toggleSelect}
          onEdit={editRow}
          onDuplicate={duplicateRow}
          onOtherSide={reconciling ? undefined : goToOtherSide}
          onDelete={deleteRow}
          onToggleStatus={changeStatus}
          onSaveTemplate={templateFromRow}
          onBulkMerge={canMerge && !mergeWhy ? () => void openMerge() : undefined}
          onBulkEdit={() => setBulkEditOpen(true)}
          onBulkDelete={deleteSelected}
          showCategory={shownColumn("category")}
          showBalance={shownColumn("runningBalance")}
          notice={
            hiddenNewer > 0 ? (
              <HiddenNotice phone count={hiddenNewer} onShow={() => setFilters(emptyFilters)} />
            ) : undefined
          }
          arrivedId={arrived}
          landOnId={landOn}
        />
      )}
      {/* Picking rows or reconciling, what it comes to and what to do with it
          stays above the bottom bar while the list scrolls (#921). */}
      {account && phone && (reconcile || selecting) && (
        <div className={phoneClasses.foot}>{reconcile ? reconcilePanel : bulkBar}</div>
      )}
      {account && phone && panels.filters && (
        <RegisterSidePanel
          title={t("filters.section")}
          onClose={() => togglePanel("filters")}
          footer={
            <>
              <Button variant="default" onClick={() => setFilters(clearedFacets(filters))}>
                {t("filters.clearAll")}
              </Button>
              {/* No number until the server has counted these filters: the
                  last ledger's count would be the wrong one. */}
              <Button onClick={() => togglePanel("filters")}>
                {pages.answered
                  ? t("filters.showRows", { count: pages.total })
                  : t("filters.showRowsPending")}
              </Button>
            </>
          }
        >
          <RegisterFilters
            sheet
            findFirst={findFirst}
            filters={filters}
            onChange={setFilters}
            payees={payeesQuery.data ?? []}
            categories={categoriesQuery.data ?? []}
            tags={tagsQuery.data ?? []}
            fmt={fmt}
          />
        </RegisterSidePanel>
      )}
      {account && phone && panels.columns && (
        <RegisterSidePanel
          title={t("register.columns")}
          hint={t("register.columnsLine")}
          onClose={() => togglePanel("columns")}
        >
          {/* What a card's second line shows: the order and widths of the
              desktop's columns mean nothing to a card. */}
          {(["category", "runningBalance"] as const).map((id) => (
            <Checkbox
              key={id}
              className={phoneClasses.columnRow}
              label={t(id === "category" ? "transactions.category" : "register.balance")}
              checked={shownColumn(id)}
              onChange={(e) => {
                const on = e.currentTarget.checked;
                void savePreferences(qc, {
                  registerColumns: { ...user?.preferences?.registerColumns, [id]: on },
                }).catch(notifyError);
              }}
            />
          ))}
        </RegisterSidePanel>
      )}

      {account && merging && (
        <MergeRowsModal
          key={merging.map((r) => r.id).join()}
          walletId={walletId}
          rows={merging}
          fmt={fmt}
          accountName={account.name}
          onClose={() => setMerging(null)}
          onMerged={merged}
        />
      )}

      <BulkEditModal
        opened={bulkEditOpen}
        onClose={() => setBulkEditOpen(false)}
        count={selected.size}
        payees={payeesQuery.data ?? []}
        categories={categoriesQuery.data ?? []}
        tags={tagsQuery.data ?? []}
        loading={bulk.isPending || bulkTags.isPending}
        onApply={(field, value) => bulk.mutate({ ids: [...selected], field, value })}
        onApplyTags={(tags, replace) => bulkTags.mutate({ ids: [...selected], tags, replace })}
      />

      {account && (
        <TransactionForm
          sendEdit={sendEdit}
          opened={formOpened || openNew}
          onClose={() => {
            form.close();
            clearNew();
            setDuplicating(null);
            setEditingTransferId(null);
            setDuplicatingTransferId(null);
          }}
          walletId={walletId}
          account={account}
          editing={editing}
          duplicate={duplicating}
          editingTransferId={editingTransferId}
          duplicateTransferId={duplicatingTransferId}
          onSaved={afterSave}
          templates={templates}
          onTemplateSaved={invalidateTemplates}
          startKind={kind === "income" || kind === "expense" ? kind : undefined}
          shared={shared || undefined}
        />
      )}
    </Stack>
  );
}

/**
 * One of the register's three balances, read as a line rather than a tile.
 *
 * Today's balance leads at full size because it answers the question people
 * actually open the register with; the other two sit beside it in a smaller
 * size. They used to be three bordered cards in a collapsible block, which cost
 * a third of the screen above the ledger to say three numbers.
 */
function BalanceFigure({
  label,
  value,
  fmt,
  help,
  lead = false,
}: {
  label: string;
  value: number;
  fmt: MoneyFormat;
  help?: string;
  lead?: boolean;
}) {
  // The figure travels from its old value to its new one. A balance changes
  // because of something the reader just did — a filter, a saved row — and
  // seeing it move says so; a figure that simply swaps does not.
  const shown = useCountUp(value);
  return (
    <Stack gap={2}>
      <Group gap={4} wrap="nowrap">
        <Text size="xs" c="dimmed">
          {label}
        </Text>
        {help && (
          <Tooltip label={help} multiline w={240} withArrow>
            <IconInfoCircle size={13} style={{ opacity: 0.5, flexShrink: 0 }} />
          </Tooltip>
        )}
      </Group>
      {/* Only the lead figure is in full-strength text: the others are context
          for it, and three equal figures would be three headlines. */}
      <Text
        data-cb-sensitive
        ff="monospace"
        fw={lead ? 600 : 500}
        fz={lead ? 26 : 17}
        c={negativeOnlyColor(value) ?? (lead ? undefined : "dimmed")}
      >
        {formatMinor(shown, fmt)}
      </Text>
    </Stack>
  );
}

/** One of the three balances on a phone: a third of the card (#921). */
function PhoneBalance({ label, value, fmt }: { label: string; value: number; fmt: MoneyFormat }) {
  const shown = useCountUp(value);
  return (
    <div className={phoneClasses.balance}>
      <div className={phoneClasses.balanceLabel}>{label}</div>
      <div
        className={phoneClasses.balanceValue}
        data-cb-sensitive
        style={{ color: negativeOnlyColor(value) }}
      >
        {formatMinor(shown, fmt)}
      </div>
    </div>
  );
}

// Why an undo was refused, by the server's code.
const UNDO_REFUSED: Record<string, string> = {
  undo_conflict: "merge.undoConflict",
  undo_stale: "merge.undoStale",
};

// BulkBar summarises the current selection and opens the bulk editor or a bulk
// delete for every selected transaction (the same actions are also on the
// register's right-click menu).
function BulkBar({
  count,
  total,
  fmt,
  onEdit,
  onDelete,
  onClear,
  onMerge,
  mergeLabel,
  mergeWhy,
}: {
  count: number;
  total: number;
  fmt: MoneyFormat;
  onEdit: () => void;
  onDelete: () => void;
  onClear: () => void;
  /** One or two rows are picked: they can be merged into one (#786). */
  onMerge?: () => void;
  mergeLabel?: string;
  /** Why the rows cannot be merged, when they cannot. */
  mergeWhy?: string;
}) {
  const { t } = useTranslation();
  const whyId = useId();
  const phone = useMediaQuery("(max-width: 47.99em)") ?? false;
  return (
    // The foot of the ledger, not a card floating above it: what is selected
    // and what it comes to, then what can be done about it.
    <Group
      gap={16}
      align="center"
      wrap="wrap"
      style={{
        padding: `${BAND_PADDING.bulk}px ${BAND_INSET}px`,
        background: "var(--cb-band-bulk)",
        borderTop: "1px solid var(--cb-ledger-border)",
      }}
    >
      <Text fz={ROW_TYPE.bulkLabel.fz} fw={ROW_TYPE.bulkLabel.fw}>
        {t("bulk.title", { count })}
      </Text>
      <Text
        data-cb-sensitive
        ff="monospace"
        fz={ROW_TYPE.bulkSum.fz}
        fw={ROW_TYPE.bulkSum.fw}
        c={amountColor(total)}
      >
        {formatMinor(total, fmt)}
      </Text>
      {onMerge && mergeWhy && (
        <Text id={whyId} fz={13} c="dimmed">
          {mergeWhy}
        </Text>
      )}
      {/* 40px buttons 16 apart, as the register board's selection bar. On a
          phone they sit two by two: the bar is as wide as the card, and a
          button past its edge could not be scrolled to. */}
      <Group
        gap={16}
        ml="auto"
        wrap="wrap"
        style={
          phone ? { display: "grid", gridTemplateColumns: "1fr 1fr", width: "100%" } : undefined
        }
      >
        {onMerge && (
          // Unavailable, it stays focusable and says why beside it, rather
          // than in a tooltip that keyboard, touch and screen readers miss.
          <Button
            variant={count === 2 ? "filled" : "default"}
            data-disabled={mergeWhy ? true : undefined}
            aria-disabled={mergeWhy ? true : undefined}
            aria-describedby={mergeWhy ? whyId : undefined}
            onClick={mergeWhy ? undefined : onMerge}
          >
            {mergeLabel}
          </Button>
        )}
        <Button variant="default" disabled={count === 0} onClick={onEdit}>
          {t("bulk.edit")}
        </Button>
        <Button
          variant="default"
          c={count === 0 ? undefined : errorColor}
          disabled={count === 0}
          onClick={onDelete}
        >
          {t("bulk.delete")}
        </Button>
        <Button variant="subtle" color="gray" onClick={onClear}>
          {t("bulk.clearSelection")}
        </Button>
      </Group>
    </Group>
  );
}

// ReconcilePanel drives the reconcile workflow: enter the statement balance,
// tick rows (checkboxes in the register) until the difference is zero, then
// finish to mark them reconciled.
export function ReconcilePanel({
  account,
  count,
  cleared,
  fmt,
  showReconciled,
  onShowReconciled,
  busy,
  waiting = false,
  onFinish,
  onCancel,
}: {
  account: Account;
  /** How many ticked rows there are to mark. */
  count: number;
  /** Initial + every amount reconciled or ticked this session (#846). */
  cleared: number;
  fmt: MoneyFormat;
  /** Whether the rows reconciled before are on screen too. */
  showReconciled: boolean;
  onShowReconciled: (on: boolean) => void;
  /** The ticked rows are being marked. */
  busy: boolean;
  /** The ticks are still to be checked against the rows on screen. */
  waiting?: boolean;
  onFinish: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const parseAmount = useAmountParser();
  const [statement, setStatement] = useState("");
  const statementMinor = parseAmount(
    statement,
    account.currencyFracDigits,
    account.currencyDecimalChar,
  );
  const diff = statementMinor === null ? null : statementMinor - cleared;
  const confirm = useConfirm();
  // A difference that is not zero is asked about first (#1007).
  const finish = async () => {
    if (statementMinor !== null && statementMinor !== cleared) {
      const amt = <span data-cb-sensitive style={{ whiteSpace: "nowrap" }} />;
      const ok = await confirm({
        title: (
          <Trans
            i18nKey="reconcile.askTitle"
            values={{ amount: formatMinor(statementMinor - cleared, fmt) }}
            components={{ amt }}
          />
        ),
        body: (
          <>
            <Trans
              i18nKey="reconcile.askBody"
              values={{
                statement: formatMinor(statementMinor, fmt),
                cleared: formatMinor(cleared, fmt),
              }}
              components={{ amt }}
            />
            {"\n\n"}
            {t("reconcile.askTicked", { count })}
          </>
        ),
        cancelLabel: t("reconcile.goBack"),
        confirmLabel: t("reconcile.finishAnyway"),
        careful: true,
      });
      if (!ok) return;
    }
    onFinish();
  };

  return (
    <Card withBorder padding="sm">
      <Group justify="space-between" align="flex-end">
        <Group align="flex-end" gap="lg">
          <TextInput
            label={t("reconcile.statementBalance")}
            value={statement}
            onChange={(e) => setStatement(e.currentTarget.value)}
            w={170}
            rightSection={<Text size="xs">{account.currencyCode}</Text>}
          />
          <div>
            <Text size="xs" c="dimmed" tt="uppercase">
              {t("reconcile.clearedBalance")}
            </Text>
            <Text data-cb-sensitive fw={600}>
              {formatMinor(cleared, fmt)}
            </Text>
          </div>
          <div>
            <Text size="xs" c="dimmed" tt="uppercase">
              {t("reconcile.difference")}
            </Text>
            <Text
              data-cb-sensitive
              fw={700}
              c={diff === null ? undefined : diff === 0 ? "var(--cb-positive)" : attentionColor}
            >
              {diff === null ? "—" : formatMinor(diff, fmt)}
            </Text>
          </div>
        </Group>
        <Group>
          <Button variant="default" disabled={busy} onClick={onCancel}>
            {t("reconcile.cancel")}
          </Button>
          <Button
            color="teal"
            disabled={count === 0 || waiting}
            loading={busy}
            onClick={() => void finish()}
          >
            {t("reconcile.finish", { count })}
          </Button>
        </Group>
      </Group>
      <Group justify="space-between" mt="xs">
        <Text size="xs" c="dimmed">
          {t("reconcile.help")}
        </Text>
        <Switch
          label={t("reconcile.showReconciled")}
          checked={showReconciled}
          onChange={(e) => onShowReconciled(e.currentTarget.checked)}
        />
      </Group>
    </Card>
  );
}

/**
 * What the filter is keeping out of sight.
 *
 * A filtered ledger whose newest line is weeks old reads as a balance that has
 * drifted, and it has not — so the register says so itself, in its own first
 * band, with the way back out of the filter right there.
 */
function HiddenNotice({
  count,
  onShow,
  phone,
}: {
  count: number;
  onShow: () => void;
  /** A phone keeps it to two lines beside its button: the title alone (#921). */
  phone?: boolean;
}) {
  const { t } = useTranslation();
  if (phone)
    return (
      <div className={phoneClasses.hiddenNotice}>
        <IconArrowUp size={15} style={{ flexShrink: 0 }} aria-hidden />
        <span className={phoneClasses.hiddenNoticeText}>
          {t("register.hiddenNewer.title", { count })}
        </span>
        <Button variant="default" h={44} fz={13} fw={500} px={12} onClick={onShow}>
          {t("register.hiddenNewer.action")}
        </Button>
      </div>
    );
  return (
    <Group
      gap={ROW_GAP}
      wrap="nowrap"
      align="center"
      style={{
        padding: `${BAND_PADDING.hiddenNotice}px ${BAND_INSET}px`,
        background: "var(--cb-band-notice)",
        borderBottom: "1px solid var(--cb-ledger-border)",
      }}
    >
      <IconArrowUp size={15} style={{ flexShrink: 0 }} />
      <Text fz={13} style={{ flex: 1, minWidth: 0 }}>
        <Text span fw={600} inherit>
          {t("register.hiddenNewer.title", { count })}
        </Text>{" "}
        <Text span c="dimmed" inherit>
          {t("register.hiddenNewer.body")}
        </Text>
      </Text>
      <Button
        variant="default"
        h={34}
        fz={12}
        fw={500}
        px={11}
        onClick={onShow}
        style={{ flexShrink: 0 }}
      >
        {t("register.hiddenNewer.action")}
      </Button>
    </Group>
  );
}
