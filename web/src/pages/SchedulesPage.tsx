import {
  ActionIcon,
  Button,
  SegmentedControl,
  Stack,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import { useElementSize, useMediaQuery } from "@mantine/hooks";
import {
  IconCalendarPlus,
  IconCalendarRepeat,
  IconChevronLeft,
  IconChevronRight,
  IconFilter,
  IconPlus,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";

import {
  deleteSchedule,
  getScheduleCalendar,
  ignoreScheduleProposal,
  listScheduleProposals,
  listSchedules,
  listTemplates,
  postScheduleNow,
  skipSchedule,
  type Schedule,
  type ScheduleOccurrence,
  type ScheduleProposal,
} from "../api/client";
import { actOnAIProposal, aiProposalsKey, type AIProposal, type AIProposalRow } from "../api/ai";
import { attentionColor, expenseColor, incomeColor } from "../amountTone";
import { useConfirm } from "../components/confirmContext";
import { EmptyState } from "../components/EmptyState";
import { asTitle, useDateFormat } from "../dates";
import { PageHeader } from "../components/PageHeader";
import { PhoneCard } from "../components/dashboard/base/PhoneCard";
import { PhoneChoiceSheet } from "../components/PhoneChoiceSheet";
import { useProposal } from "../components/proposalData";
import { SubscriptionProposal } from "../components/SubscriptionProposal";
import { Kpi, KpiStrip } from "../components/KpiStrip";
import { formatMagnitude, formatMinor } from "../money";
import { useToday } from "../useToday";
import { useWallet } from "../wallet/WalletProvider";
import {
  Legend,
  MiniMonth,
  MonthCalendar,
  NeedsYou,
  OccurrenceRow,
} from "./schedules/CalendarView";
import { useOccurrenceLabel, useShortDate } from "./schedules/labels";
import { accountFormat, useAccountMoney } from "./schedules/money";
import { OccurrenceIcon } from "./schedules/OccurrenceIcon";
import { OccurrenceSheet } from "./schedules/OccurrenceSheet";
import {
  addDays,
  commitments,
  inFlow,
  isMonth,
  isPaid,
  missingPayee,
  monthFigures,
  monthGrid,
  monthOf,
  needsYou,
  nextUp,
  occurrenceKey,
  shiftMonth,
  type Flow,
} from "./schedules/scheduleCalendar";
import { ScheduleList } from "./schedules/ScheduleList";
import { ScheduleSheet } from "./schedules/ScheduleSheet";
import { MissingPayeeBanner } from "./schedules/MissingPayeeBanner";
import { FoundPayments } from "./schedules/FoundPayments";
import { CalendarFeedSheet } from "./schedules/CalendarFeedSheet";
import classes from "./schedules/schedules.module.css";
import reg from "./RegisterPhone.module.css";
import { useWeekStart } from "../i18n/week";
import { notifyError } from "../notifyError";

/** How far back "Needs you" looks for something never registered. */
const NOW_BACK_DAYS = 60;
/** The calendar endpoint's longest span, less a day. */
const MAX_SPAN_DAYS = 99;

/**
 * Schedules (#546): what comes round, on a calendar of the month, and the
 * schedules behind it. It took in the Bills page, which showed each schedule's
 * next unregistered occurrence and so, for a reader who registers months
 * ahead, the bills after those months instead of this one's.
 *
 * The calendar shows every occurrence where it falls — registered ahead, on
 * the day or late, or still to register — and "Needs you" beside it holds what
 * is waiting to be registered. Reconciling stays in the register: a registered
 * occurrence opens there, on its row.
 */
export function SchedulesPage() {
  const { t, i18n } = useTranslation();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { currentWallet } = useWallet();
  const walletId = currentWallet?.id ?? 0;
  const phone = useMediaQuery("(max-width: 47.99em)", false, { getInitialValueInEffect: false });
  // Below this width a day of the month grid is too narrow for an amount, so
  // the calendar takes the phone's form: a small month, then the month's list.
  const { ref: pageRef, width: pageWidth } = useElementSize();
  const compact = phone || (pageWidth > 0 && pageWidth < 760);
  const today = useToday();
  const short = useShortDate();
  const fmtDate = useDateFormat();
  // A phone's dates are in the reader's own format, as on its other pages.
  const day = phone ? fmtDate : short;
  const label = useOccurrenceLabel();
  const money = useAccountMoney(walletId);

  // The view, the month and the flow live in the URL, so a link or a reload
  // lands on the same page.
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "list" ? "list" : "calendar";
  const monthParam = params.get("month");
  const month = isMonth(monthParam) ? monthParam : monthOf(today);
  const flowParam = params.get("flow");
  const flow: Flow = flowParam === "out" || flowParam === "in" ? flowParam : "all";
  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value == null) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };

  const schedulesQuery = useQuery({
    queryKey: ["schedules", walletId],
    queryFn: () => listSchedules(walletId),
    enabled: walletId > 0,
  });
  const schedules = useMemo(() => schedulesQuery.data ?? [], [schedulesQuery.data]);
  const templatesQuery = useQuery({
    queryKey: ["templates", walletId],
    queryFn: () => listTemplates(walletId),
    enabled: walletId > 0,
  });
  const templateAccount = useMemo(
    () => new Map((templatesQuery.data ?? []).map((tp) => [tp.id, tp.accountId ?? undefined])),
    [templatesQuery.data],
  );

  // The month on screen: every day of the weeks it spans.
  const weekStart = useWeekStart();
  const days = useMemo(() => monthGrid(month, weekStart), [month, weekStart]);
  const monthQuery = useQuery({
    queryKey: ["schedule-calendar", walletId, days[0], days.at(-1), today],
    queryFn: () => getScheduleCalendar(walletId, days[0], days.at(-1)!, today),
    enabled: walletId > 0 && schedules.length > 0,
  });
  // Now, whatever month is on screen: what is late, and what comes next.
  const nowFrom = addDays(today, -NOW_BACK_DAYS);
  const nowQuery = useQuery({
    queryKey: ["schedule-calendar", walletId, nowFrom, addDays(nowFrom, MAX_SPAN_DAYS), today],
    queryFn: () => getScheduleCalendar(walletId, nowFrom, addDays(nowFrom, MAX_SPAN_DAYS), today),
    enabled: walletId > 0 && schedules.length > 0,
  });
  // The recurring payments found in the transactions with no schedule (#693).
  const proposalsQuery = useQuery({
    queryKey: ["schedule-proposals", walletId, today],
    queryFn: () => listScheduleProposals(walletId, today),
    enabled: walletId > 0,
  });
  const proposals = proposalsQuery.data ?? [];
  const monthOccurrences = useMemo(() => monthQuery.data?.occurrences ?? [], [monthQuery.data]);
  const nowOccurrences = useMemo(() => nowQuery.data?.occurrences ?? [], [nowQuery.data]);
  const shown = useMemo(
    () => monthOccurrences.filter((o) => inFlow(o, flow)),
    [monthOccurrences, flow],
  );
  const figures = useMemo(() => monthFigures(monthOccurrences, month), [monthOccurrences, month]);
  // A phone's All / Out / In reaches Needs you and the figures too (#923).
  const needs = useMemo(
    () => needsYou(phone ? nowOccurrences.filter((o) => inFlow(o, flow)) : nowOccurrences, today),
    [nowOccurrences, today, phone, flow],
  );
  const showOut = !phone || flow !== "in";
  const showIn = !phone || flow !== "out";
  const upcoming = useMemo(
    () => nextUp(nowOccurrences, today, new Set(needs)),
    [nowOccurrences, today, needs],
  );
  const perPeriod = useMemo(() => commitments(schedules), [schedules]);
  const phoneEmpty = (key: "schedules.emptyMonth" | "schedules.emptyFiltered") => (
    <p className={classes.phoneEmpty}>{t(key)}</p>
  );
  const withoutPayee = useMemo(() => schedules.filter(missingPayee), [schedules]);
  // Each schedule's occurrence in the current month, for the list's last column.
  const thisMonth = useMemo(() => {
    const m = new Map<number, ScheduleOccurrence>();
    const current = monthOf(today);
    for (const o of nowOccurrences)
      if (o.scheduleId != null && monthOf(o.date) === current && !m.has(o.scheduleId))
        m.set(o.scheduleId, o);
    return m;
  }, [nowOccurrences, today]);

  const invalidate = () => {
    for (const key of [
      "schedules",
      "templates",
      "schedule-calendar",
      "schedule-proposals",
      "register",
      "bills",
      "dashboard",
      "accounts",
    ])
      void qc.invalidateQueries({ queryKey: [key, walletId] });
  };
  const onError = (err: unknown) => notifyError(err);
  const register = useMutation({
    mutationFn: (v: { id: number; nextDue?: string }) =>
      postScheduleNow(walletId, v.id, { nextDue: v.nextDue }),
    onSuccess: invalidate,
    onError,
  });
  const skip = useMutation({
    mutationFn: (v: { id: number; nextDue?: string }) => skipSchedule(walletId, v.id, v.nextDue),
    onSuccess: invalidate,
    onError,
  });
  const ignore = useMutation({
    mutationFn: (p: ScheduleProposal) => ignoreScheduleProposal(walletId, p.payeeId, p.cadence),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["schedule-proposals", walletId] }),
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: number) => deleteSchedule(walletId, id),
    onSuccess: invalidate,
    onError,
  });

  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<Schedule | null>(null);
  const [opened, setOpened] = useState<ScheduleOccurrence | null>(null);
  // The schedules without a payee, as they were when the reader set out to
  // complete them one by one; null otherwise.
  const [walk, setWalk] = useState<number[] | null>(null);
  // The add-to-calendar sheet (#694).
  const [feedOpen, setFeedOpen] = useState(false);
  // A phone's All / Out / In, from the bar's Filters slot (#923).
  const [flowOpen, setFlowOpen] = useState(false);
  // The proposal a new schedule is filled in from.
  const [seed, setSeed] = useState<ScheduleProposal | null>(null);
  // The AI's subscription proposal row the sheet was opened from (#699), and
  // the new amount of a raised one.
  const [applying, setApplying] = useState<{
    proposalId: number;
    scheduleId: number;
    amount: number | null;
  } | null>(null);
  const openSchedule = (s: Schedule | null, walking = false) => {
    if (!walking) setWalk(null);
    setSeed(null);
    setApplying(null);
    setOpened(null);
    setEditing(s);
    setSheetOpen(true);
  };
  // ?schedule=ID opens that schedule's sheet: the templates page links here for
  // a template a schedule posts (#560). Seeded during render, once the list has
  // it; closing the sheet drops it from the URL.
  const deepLink = Number(params.get("schedule")) || null;
  const [linkOpened, setLinkOpened] = useState<number | null>(null);
  if (deepLink !== null && deepLink !== linkOpened && schedulesQuery.isSuccess) {
    setLinkOpened(deepLink);
    const s = schedules.find((x) => x.id === deepLink);
    if (s) openSchedule(s);
  }
  const scheduleOf = (o: ScheduleOccurrence) =>
    schedules.find((s) => s.id === o.scheduleId) ?? null;
  // Who a phone's card names, as All schedules and the dashboard do.
  const payeeOf = (o: ScheduleOccurrence) => scheduleOf(o)?.payeeName || o.name;

  // The AI's subscription proposal (#699): Apply opens the schedule, a raised
  // one with the new amount filled in; its row is done once the schedule is
  // saved or deleted. Rows of schedules deleted since are left out.
  // ?apply=proposal:schedule comes from the other pages.
  const proposed = useProposal(walletId, "subscriptions");
  const subscriptions = useMemo(() => {
    if (!proposed || !schedulesQuery.isSuccess) return undefined;
    const rows = proposed.basis.rows.filter((r) => schedules.some((s) => s.id === r.scheduleId));
    return rows.length > 0 ? { ...proposed, basis: { ...proposed.basis, rows } } : undefined;
  }, [proposed, schedules, schedulesQuery.isSuccess]);
  const applyRow = (p: AIProposal, r: AIProposalRow) => {
    const s = schedules.find((x) => x.id === r.scheduleId);
    if (!s) return;
    openSchedule(s);
    setApplying({
      proposalId: p.id,
      scheduleId: s.id,
      amount: r.reason === "raised" ? r.proposed : null,
    });
  };
  const applyLink = params.get("apply");
  const [seenApply, setSeenApply] = useState<string | null>(null);
  if (applyLink && applyLink !== seenApply && subscriptions) {
    setSeenApply(applyLink);
    const [pid, sid] = applyLink.split(":").map(Number);
    const row =
      subscriptions.id === pid && subscriptions.basis.rows.find((r) => r.scheduleId === sid);
    if (row) applyRow(subscriptions, row);
  }
  const applied = (scheduleId: number) => {
    if (applying?.scheduleId !== scheduleId) return;
    setApplying(null);
    void actOnAIProposal(walletId, applying.proposalId, "applied", { scheduleId })
      .then(() => qc.invalidateQueries({ queryKey: aiProposalsKey(walletId) }))
      .catch(notifyError);
  };
  // A registered occurrence is a transaction: it opens in the register, on its
  // row, where it can be reconciled. One still to register opens in the sheet.
  const openOccurrence = (o: ScheduleOccurrence) => {
    if (o.state === "registered" && o.transactionId != null) {
      navigate(`/transactions?account=${o.accountId}&txn=${o.transactionId}`);
      return;
    }
    setOpened(o);
  };
  const askDelete = async (s: Schedule) => {
    const ok = await confirm({
      title: t("schedules.confirmDeleteTitle"),
      body: t("schedules.confirmDeleteBody"),
      confirmLabel: t("schedules.delete"),
      danger: true,
    });
    if (ok) {
      remove.mutate(s.id);
      applied(s.id);
      setSheetOpen(false);
    }
  };
  const history = useMemo(() => {
    if (!opened) return [];
    const seen = new Set<string>();
    return [...nowOccurrences, ...monthOccurrences]
      .filter(
        (o) =>
          o.state === "registered" &&
          o.scheduleId === opened.scheduleId &&
          o.date < opened.date &&
          !seen.has(occurrenceKey(o)) &&
          seen.add(occurrenceKey(o)),
      )
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 3);
  }, [opened, nowOccurrences, monthOccurrences]);

  if (!currentWallet) return null;

  const accountName = (id: number) => money.byId.get(id)?.name ?? "";
  const monthTitle = new Intl.DateTimeFormat(i18n.language, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${month}-01T00:00:00Z`));
  const fmt = (n: number) => formatMinor(n, money.base);
  // Out totals are stored negative; a figure labelled "out" says how much (#805).
  const size = (n: number) => formatMagnitude(n, money.base);

  const addButton = (
    <Button
      data-tour="schedules-add"
      leftSection={<IconPlus size={16} />}
      onClick={() => openSchedule(null)}
    >
      {t("schedules.add")}
    </Button>
  );
  const views = (
    <SegmentedControl
      data-tour="schedules-views"
      value={view}
      onChange={(v) => setParam("view", v === "list" ? "list" : null)}
      data={[
        { value: "calendar", label: t("schedules.view.calendar") },
        { value: "list", label: t("schedules.view.list") },
      ]}
    />
  );
  // The schedules in a phone's calendar (#694): offered in the calendar view
  // only, at the end of its bar; the icon alone on a phone.
  const feedButton = phone ? (
    <Tooltip label={t("schedules.feed.title")}>
      <ActionIcon
        variant="default"
        size={36}
        onClick={() => setFeedOpen(true)}
        aria-label={t("schedules.feed.title")}
      >
        <IconCalendarPlus size={18} />
      </ActionIcon>
    </Tooltip>
  ) : (
    <Button
      variant="default"
      leftSection={<IconCalendarPlus size={16} />}
      onClick={() => setFeedOpen(true)}
      ml="auto"
    >
      {t("schedules.feed.title")}
    </Button>
  );
  const flows = (
    <SegmentedControl
      value={flow}
      onChange={(v) => setParam("flow", v === "all" ? null : v)}
      data={[
        { value: "all", label: t("schedules.flow.all") },
        { value: "out", label: t("schedules.flow.out") },
        { value: "in", label: t("schedules.flow.in") },
      ]}
    />
  );
  const stepper = (
    <>
      <ActionIcon
        variant="default"
        size={36}
        aria-label={t("schedules.prevMonth")}
        onClick={() => setParam("month", shiftMonth(month, -1))}
      >
        <IconChevronLeft size={16} />
      </ActionIcon>
      <div
        className={classes.month}
        aria-live="polite"
        style={phone ? { flex: 1, minWidth: 0 } : undefined}
      >
        {asTitle(monthTitle, i18n.language)}
      </div>
      <ActionIcon
        variant="default"
        size={36}
        aria-label={t("schedules.nextMonth")}
        onClick={() => setParam("month", shiftMonth(month, 1))}
      >
        <IconChevronRight size={16} />
      </ActionIcon>
    </>
  );
  const needsPanel = (
    <NeedsYou
      needs={needs}
      upcoming={upcoming}
      format={money.format}
      accountName={accountName}
      onOpen={openOccurrence}
      onRegister={(o) =>
        o.scheduleId != null && register.mutate({ id: o.scheduleId, nextDue: o.nextDue })
      }
      onSkip={(o) => o.scheduleId != null && skip.mutate({ id: o.scheduleId, nextDue: o.nextDue })}
      onEditSchedule={(o) => openSchedule(scheduleOf(o))}
      busy={register.isPending || skip.isPending}
      showNextUp={!compact}
      phone={phone}
      nameOf={phone ? payeeOf : undefined}
    />
  );

  // A phone's list follows the bar's All / Out / In too; the desktop's has no flow.
  const listed = phone
    ? schedules.filter((s) =>
        inFlow({ amount: s.templateAmount, isTransfer: s.templateIsTransfer }, flow),
      )
    : schedules;

  const calendarFigures = (
    <KpiStrip phoneLead>
      {showOut && (
        <Kpi
          label={t("schedules.fig.toPay")}
          value={fmt(figures.toPay)}
          sub={
            figures.toPay === figures.outTotal
              ? t("schedules.fig.toPayAllSub", { month: monthTitle })
              : t("schedules.fig.toPaySub", { total: fmt(figures.outTotal), month: monthTitle })
          }
          subSensitive
          testId="schedules-to-pay"
        />
      )}
      {showOut && figures.overdueCount > 0 && (
        <Kpi
          label={t("schedules.fig.overdue")}
          value={fmt(figures.overdue)}
          color={attentionColor}
          sub={
            figures.overdueCount === 1 && figures.firstOverdue
              ? t("schedules.fig.overdueOne", {
                  name: phone ? payeeOf(figures.firstOverdue) : figures.firstOverdue.name,
                  date: day(figures.firstOverdue.date),
                })
              : t("schedules.fig.overdueMany", { count: figures.overdueCount })
          }
          subSensitive={figures.overdueCount === 1}
        />
      )}
      {!phone && figures.overdueCount === 0 && figures.outCount > 0 && (
        <Kpi
          label={t("status.2")}
          value={fmt(figures.paid)}
          sub={t("schedules.fig.paidSub", { paid: figures.paidCount, count: figures.outCount })}
        />
      )}
      {showIn && (figures.inTotal > 0 || !showOut) && (
        <Kpi
          label={t("schedules.fig.in")}
          value={fmt(figures.inTotal)}
          color={incomeColor}
          sub={
            figures.received >= figures.inTotal
              ? t("schedules.fig.allReceived")
              : t("schedules.fig.toCome", { amount: fmt(figures.inTotal - figures.received) })
          }
          subSensitive={figures.received < figures.inTotal}
        />
      )}
    </KpiStrip>
  );
  // What the schedules add up to in the next twelve months (#693).
  const listFigures = (
    <KpiStrip phoneLead>
      {showOut && (
        <Kpi
          label={t("schedules.fig.outYear")}
          value={size(perPeriod.year.out)}
          color={expenseColor}
          sub={t("schedules.fig.perMonthFrom", {
            amount: size(perPeriod.month.out),
            count: listed.length,
          })}
          subSensitive
        />
      )}
      {showIn && (
        <Kpi
          label={t("schedules.fig.inYear")}
          value={fmt(perPeriod.year.in)}
          color={incomeColor}
          sub={t("schedules.fig.perMonth", { amount: fmt(perPeriod.month.in) })}
          subSensitive
        />
      )}
    </KpiStrip>
  );
  const subscriptionBox = subscriptions && (
    <SubscriptionProposal walletId={walletId} proposal={subscriptions} onApply={applyRow} />
  );
  const found = (columns: 1 | 2) => (
    <FoundPayments
      proposals={proposals}
      format={money.format}
      columns={columns}
      onCreate={(p) => {
        openSchedule(null);
        setSeed(p);
      }}
      onIgnore={(p) => ignore.mutate(p)}
      busy={ignore.isPending}
    />
  );

  const monthList = shown
    .filter((o) => monthOf(o.date) === month)
    .map((o) => (
      <OccurrenceRow
        key={occurrenceKey(o)}
        o={o}
        format={money.format}
        meta={`${short(o.date)} · ${label(o)}`}
        onOpen={openOccurrence}
      />
    ));

  // The phone (#923, the #824 mockup): two tabs across the top, the figures,
  // what needs the reader, then the month as a small grid over its list.
  const phoneTabs = (
    <div
      className={`${reg.bleed} ${classes.tabs}`}
      role="tablist"
      aria-label={t("schedules.view.label")}
      data-tour="schedules-views"
    >
      {(["calendar", "list"] as const).map((v) => (
        <UnstyledButton
          key={v}
          role="tab"
          aria-selected={view === v}
          className={classes.tab}
          onClick={() => setParam("view", v === "list" ? "list" : null)}
        >
          {t(`schedules.view.${v}`)}
        </UnstyledButton>
      ))}
    </div>
  );
  const phoneMonth = (
    <div className={classes.phoneMonth}>
      <div className={reg.period}>
        <ActionIcon
          variant="subtle"
          color="gray"
          size={44}
          aria-label={t("schedules.prevMonth")}
          onClick={() => setParam("month", shiftMonth(month, -1))}
        >
          <IconChevronLeft size={20} />
        </ActionIcon>
        <div className={reg.periodName} aria-live="polite">
          {asTitle(monthTitle, i18n.language)}
        </div>
        <ActionIcon
          variant="subtle"
          color="gray"
          size={44}
          aria-label={t("schedules.nextMonth")}
          onClick={() => setParam("month", shiftMonth(month, 1))}
        >
          <IconChevronRight size={20} />
        </ActionIcon>
      </div>
      <MiniMonth month={month} days={days} occurrences={shown} today={today} weekdays="short" />
      <Legend />
      {!shown.some((o) => monthOf(o.date) === month) ? (
        phoneEmpty(flow === "all" ? "schedules.emptyMonth" : "schedules.emptyFiltered")
      ) : (
        <>
          <div className={reg.dayHead}>
            {month === monthOf(today)
              ? t("schedules.list.thisMonth")
              : asTitle(monthTitle, i18n.language)}
          </div>
          <div className={`${reg.rows} ${classes.monthRows}`} data-testid="schedules-month">
            {shown
              .filter((o) => monthOf(o.date) === month)
              .map((o) => (
                <PhoneCard
                  key={occurrenceKey(o)}
                  onClick={() => openOccurrence(o)}
                  icon={
                    <span
                      className={classes.cardIcon}
                      data-state={o.state}
                      data-paid={isPaid(o) || undefined}
                    >
                      <OccurrenceIcon o={o} size={15} />
                    </span>
                  }
                  who={payeeOf(o)}
                  amount={o.amount}
                  currency={accountFormat(money.byId.get(o.accountId))}
                >
                  {[fmtDate(o.date), label(o), accountName(o.accountId)]
                    .filter(Boolean)
                    .join(" · ")}
                </PhoneCard>
              ))}
          </div>
        </>
      )}
    </div>
  );
  return (
    <Stack ref={pageRef} className={classes.page} gap={phone ? "sm" : "lg"}>
      <PageHeader
        tour="schedules"
        title={t("schedules.title")}
        main={schedules.length > 0 ? addButton : undefined}
        bar={{
          main: {
            label: t("schedules.add"),
            short: t("schedules.addShort"),
            icon: IconPlus,
            onClick: () => openSchedule(null),
            tour: "schedules-add",
          },
          filters:
            schedules.length > 0
              ? {
                  label: t("filters.section"),
                  icon: IconFilter,
                  count: flow === "all" ? undefined : 1,
                  open: flowOpen,
                  onClick: () => setFlowOpen((o) => !o),
                }
              : null,
          more: [
            {
              label: t("schedules.feed.title"),
              hint: t("schedules.feed.sub", { wallet: currentWallet.title }),
              icon: IconCalendarPlus,
              onClick: () => setFeedOpen(true),
            },
          ],
        }}
      />

      {phone && schedules.length > 0 && phoneTabs}

      {withoutPayee.length > 0 && (
        <MissingPayeeBanner
          count={withoutPayee.length}
          phone={phone}
          onStart={() => {
            setWalk(withoutPayee.map((s) => s.id));
            openSchedule(withoutPayee[0], true);
          }}
        />
      )}

      {schedules.length === 0 && schedulesQuery.isSuccess && (
        <EmptyState
          icon={IconCalendarRepeat}
          message={t("schedules.empty")}
          hint={t("schedules.emptyHint")}
          action={addButton}
        />
      )}
      {schedules.length === 0 && found(phone ? 1 : 2)}

      {schedules.length > 0 && view === "calendar" && (
        <>
          {calendarFigures}
          {subscriptionBox}
          {phone ? (
            <>
              {needsPanel}
              {phoneMonth}
              {found(1)}
            </>
          ) : compact ? (
            <>
              <div className={classes.bar}>
                {views}
                {flows}
                {feedButton}
              </div>
              <div className={classes.bar} style={{ flexWrap: "nowrap" }}>
                {stepper}
              </div>
              {needsPanel}
              {found(1)}
              <MiniMonth month={month} days={days} occurrences={shown} today={today} />
              {monthList.length > 0 && <div className={classes.card}>{monthList}</div>}
            </>
          ) : (
            <>
              <div className={classes.bar}>
                {views}
                <span className={classes.gap} />
                {stepper}
                <Button variant="default" onClick={() => setParam("month", null)}>
                  {t("schedules.today")}
                </Button>
                <span className={classes.gap} />
                {flows}
                {feedButton}
              </div>
              <div className={classes.main}>
                <MonthCalendar
                  month={month}
                  days={days}
                  occurrences={shown}
                  today={today}
                  format={money.format}
                  onOpen={openOccurrence}
                />
                <div className={classes.side}>
                  {needsPanel}
                  {found(1)}
                </div>
              </div>
              <Legend />
            </>
          )}
        </>
      )}

      {schedules.length > 0 && view === "list" && (
        <>
          {listFigures}
          {!phone && <div className={classes.bar}>{views}</div>}
          {subscriptionBox}
          {!phone && found(2)}
          {phone && listed.length === 0 ? (
            phoneEmpty("schedules.emptyFiltered")
          ) : (
            <ScheduleList
              schedules={listed}
              thisMonth={thisMonth}
              today={today}
              phone={phone}
              format={money.format}
              currencyOf={(id) => (id != null ? accountFormat(money.byId.get(id)) : money.base)}
              accountOf={(s) => {
                const id = templateAccount.get(s.templateId);
                return { id, name: id != null ? accountName(id) : "" };
              }}
              actions={{
                onEdit: openSchedule,
                onRegister: (s) => register.mutate(s),
                onSkip: (s) => skip.mutate(s),
                onDelete: (s) => void askDelete(s),
              }}
            />
          )}
          {phone && found(1)}
        </>
      )}

      <OccurrenceSheet
        walletId={walletId}
        occurrence={opened}
        account={opened ? money.byId.get(opened.accountId) : undefined}
        history={history}
        today={today}
        format={money.format}
        onClose={() => setOpened(null)}
        onDone={invalidate}
        onEditSchedule={(o) => openSchedule(scheduleOf(o))}
      />
      <ScheduleSheet
        opened={sheetOpen}
        onClose={() => {
          setSheetOpen(false);
          setWalk(null);
          setApplying(null);
          if (deepLink !== null || applyLink) {
            const next = new URLSearchParams(params);
            next.delete("schedule");
            next.delete("apply");
            setParams(next, { replace: true });
          }
        }}
        walletId={walletId}
        editing={editing}
        seed={seed}
        amount={applying && applying.scheduleId === editing?.id ? applying.amount : null}
        walk={
          walk && editing && walk.includes(editing.id)
            ? { index: walk.indexOf(editing.id), total: walk.length }
            : null
        }
        onSavedNext={() => {
          const next = walk && editing && walk[walk.indexOf(editing.id) + 1];
          const s = next ? schedules.find((x) => x.id === next) : undefined;
          if (s) setEditing(s);
          return !!s;
        }}
        onSaved={() => {
          invalidate();
          if (!editing) return;
          // A split keeps its amount, so the higher price is still to be dealt with.
          const split = templatesQuery.data?.find((tp) => tp.id === editing.templateId)?.isSplit;
          if (applying?.amount == null || !split) applied(editing.id);
        }}
        onDelete={(s) => void askDelete(s)}
      />
      {phone && (
        <PhoneChoiceSheet
          opened={flowOpen}
          onClose={() => setFlowOpen(false)}
          title={t("filters.section")}
          options={(["all", "out", "in"] as const).map((f) => ({
            value: f,
            label: t(`schedules.flow.${f}`),
          }))}
          value={flow}
          onChange={(v) => setParam("flow", v === "all" ? null : v)}
        />
      )}
      <CalendarFeedSheet
        opened={feedOpen}
        onClose={() => setFeedOpen(false)}
        walletId={walletId}
        walletTitle={currentWallet?.title ?? ""}
      />
    </Stack>
  );
}
