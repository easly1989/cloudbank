import { ActionIcon, Button, Menu, UnstyledButton, VisuallyHidden } from "@mantine/core";
import { IconAlertCircle, IconCalendarEvent, IconDots } from "@tabler/icons-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import type { ScheduleOccurrence } from "../../api/client";
import { amountColor } from "../../amountTone";
import { useDateFormat } from "../../dates";
import { useWeekStart, weekdayNames } from "../../i18n/week";
import { STATUS_ICONS } from "../../components/statusIcons";
import { useOccurrenceLabel, useShortDate } from "./labels";
import { OccurrenceIcon } from "./OccurrenceIcon";
import { isPaid, monthOf, occurrenceKey } from "./scheduleCalendar";
import classes from "./schedules.module.css";

type Format = (amount: number, accountId?: number) => string;

/** The week's days in the reader's language, from the day it starts on. */
function useWeekdays(style: "short" | "narrow") {
  const { i18n } = useTranslation();
  const weekStart = useWeekStart();
  return useMemo(
    () => weekdayNames(i18n.language, style, weekStart),
    [i18n.language, style, weekStart],
  );
}

const byDay = (occurrences: ScheduleOccurrence[]) => {
  const m = new Map<string, ScheduleOccurrence[]>();
  for (const o of occurrences) m.set(o.date, [...(m.get(o.date) ?? []), o]);
  return m;
};

/**
 * The month as a calendar: every day of the weeks it spans, and on each day
 * what comes due on it, with where it stands. The days of the months around it
 * show too, faintly — a bill registered ahead for the 1st of next month is
 * something the reader wants to see at the end of this one.
 */
export function MonthCalendar({
  month,
  days,
  occurrences,
  today,
  format,
  onOpen,
}: {
  month: string;
  days: string[];
  occurrences: ScheduleOccurrence[];
  today: string;
  format: Format;
  onOpen: (o: ScheduleOccurrence) => void;
}) {
  const weekdays = useWeekdays("short");
  const label = useOccurrenceLabel();
  const on = useMemo(() => byDay(occurrences), [occurrences]);
  return (
    <div className={classes.card} data-testid="schedules-calendar">
      <div className={classes.weekdays} aria-hidden>
        {weekdays.map((d) => (
          <div key={d}>{d}</div>
        ))}
      </div>
      <div className={classes.grid}>
        {days.map((d, i) => {
          const outside = monthOf(d) !== month;
          return (
            <div
              key={d}
              className={classes.day}
              data-outside={outside || undefined}
              data-weekend={i % 7 >= 5 || undefined}
              data-today={d === today || undefined}
              data-date={d}
            >
              <span className={classes.dayNumber}>{Number(d.slice(8))}</span>
              {(on.get(d) ?? []).map((o) => (
                <UnstyledButton
                  key={occurrenceKey(o)}
                  className={classes.chip}
                  data-state={o.state}
                  data-paid={isPaid(o) || undefined}
                  data-outside={outside || undefined}
                  onClick={() => onOpen(o)}
                  title={`${o.name}, ${format(o.amount, o.accountId)}`}
                >
                  <OccurrenceIcon o={o} decorative />
                  <span className={classes.chipName} data-truncate-ok>
                    {o.name}
                  </span>
                  <span className={classes.chipAmount} style={{ color: amountColor(o.amount) }}>
                    {format(o.amount, o.accountId)}
                  </span>
                  <VisuallyHidden>{label(o)}</VisuallyHidden>
                </UnstyledButton>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The key under the calendar: one icon per state, each named. */
export function Legend() {
  const { t } = useTranslation();
  const [None, Cleared, Reconciled] = STATUS_ICONS;
  return (
    <div className={classes.legend}>
      <span>
        <IconCalendarEvent size={13} aria-hidden />
        {t("schedules.state.todo")}
      </span>
      <span>
        <None size={13} aria-hidden />
        {t("schedules.state.registered")}
      </span>
      <span>
        <Cleared size={13} aria-hidden />
        {t("status.1")}
      </span>
      <span>
        <Reconciled size={13} aria-hidden />
        {t("status.2")}
      </span>
      <span className={classes.late}>
        <IconAlertCircle size={13} aria-hidden />
        {t("schedules.state.overdue")}
      </span>
    </div>
  );
}

/**
 * The month on a phone: seven narrow columns with an icon under each day that
 * has something on it. The occurrences themselves are listed under it.
 */
export function MiniMonth({
  month,
  days,
  occurrences,
  today,
  weekdays: style = "narrow",
}: {
  month: string;
  days: string[];
  occurrences: ScheduleOccurrence[];
  today: string;
  /** A phone's month names its days in short (#923's mockup). */
  weekdays?: "short" | "narrow";
}) {
  const weekdays = useWeekdays(style);
  const on = useMemo(() => byDay(occurrences), [occurrences]);
  const fmtDate = useDateFormat();
  const label = useOccurrenceLabel();
  return (
    <div className={`${classes.card} ${classes.mini}`} data-testid="schedules-calendar">
      {weekdays.map((d, i) => (
        <div key={i} className={classes.miniWeekday} aria-hidden>
          {d}
        </div>
      ))}
      {days.map((d) => {
        const list = on.get(d) ?? [];
        // The day's most pressing occurrence speaks for it.
        const first =
          list.find((o) => o.state === "overdue") ??
          list.find((o) => o.state === "due") ??
          list.find((o) => !isPaid(o)) ??
          list[0];
        return (
          <div
            key={d}
            className={classes.miniDay}
            data-outside={monthOf(d) !== month || undefined}
            data-today={d === today || undefined}
            data-date={d}
          >
            <span aria-hidden>{Number(d.slice(8))}</span>
            {/* The day in full, and what stands on it, for a screen reader. */}
            <VisuallyHidden>
              {[fmtDate(d), ...list.map((o) => `${o.name}, ${label(o)}`)].join("; ")}
            </VisuallyHidden>
            {first && (
              <span
                className={classes.miniMark}
                data-state={first.state}
                data-paid={isPaid(first) || undefined}
              >
                <OccurrenceIcon o={first} size={12} decorative />
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** One occurrence as a row: on a phone's month list, and in "Next up". */
export function OccurrenceRow({
  o,
  format,
  meta,
  onOpen,
  quiet = false,
  upcoming = false,
}: {
  o: ScheduleOccurrence;
  format: Format;
  meta: string;
  onOpen: (o: ScheduleOccurrence) => void;
  quiet?: boolean;
  upcoming?: boolean;
}) {
  return (
    <UnstyledButton
      className={classes.item}
      data-state={o.state}
      data-quiet={quiet || undefined}
      onClick={() => onOpen(o)}
    >
      <OccurrenceIcon o={o} size={16} upcoming={upcoming} />
      <div style={{ minWidth: 0 }}>
        <div className={classes.itemName}>{o.name}</div>
        <div className={classes.itemMeta}>{meta}</div>
      </div>
      <div className={classes.itemAmount} style={{ color: amountColor(o.amount) }}>
        {format(o.amount, o.accountId)}
      </div>
    </UnstyledButton>
  );
}

/**
 * What needs the reader, and what comes next. Only registering happens here:
 * reconciling is the register's work, and a registered bill opens there.
 */
export function NeedsYou({
  needs,
  upcoming,
  format,
  accountName,
  onOpen,
  onRegister,
  onSkip,
  onEditSchedule,
  busy,
  showNextUp = true,
  phone = false,
  nameOf = (o) => o.name,
}: {
  needs: ScheduleOccurrence[];
  upcoming: ScheduleOccurrence[];
  format: Format;
  accountName: (id: number) => string;
  onOpen: (o: ScheduleOccurrence) => void;
  onRegister: (o: ScheduleOccurrence) => void;
  onSkip: (o: ScheduleOccurrence) => void;
  onEditSchedule: (o: ScheduleOccurrence) => void;
  busy: boolean;
  showNextUp?: boolean;
  /** A phone's card (#923): the count beside the title, 44px buttons, the
      reader's own date format. */
  phone?: boolean;
  /** Who or what an occurrence is called. */
  nameOf?: (o: ScheduleOccurrence) => string;
}) {
  const { t } = useTranslation();
  const intl = useShortDate();
  const fmtDate = useDateFormat();
  const short = phone ? fmtDate : intl;
  // One filled Register on a phone's screen: the first; the rest outlined.
  const primary = needs.findIndex((o) => o.next && o.scheduleId != null);
  const upcomingMeta = (o: ScheduleOccurrence) =>
    t(
      o.state === "registered"
        ? "schedules.meta.ahead"
        : o.autoPost
          ? "schedules.meta.auto"
          : "schedules.meta.todo",
      { date: short(o.date) },
    );
  return (
    <div
      className={classes.card}
      data-testid="schedules-needs-you"
      data-tour="schedules-needs"
      data-phone={phone || undefined}
    >
      <div className={classes.sideHead}>
        <div className={classes.sideTitle}>{t("schedules.needsYou")}</div>
        <div className={classes.sideSub}>
          {needs.length
            ? t("schedules.toRegister", { count: needs.length })
            : t("schedules.allDone")}
        </div>
      </div>
      {needs.map((o, i) => (
        <div
          key={occurrenceKey(o)}
          className={classes.item}
          data-state={o.state}
          data-testid="needs-item"
        >
          <OccurrenceIcon o={o} size={16} />
          <UnstyledButton onClick={() => onOpen(o)} style={{ minWidth: 0 }}>
            <div className={classes.itemName}>{nameOf(o)}</div>
            <div className={classes.itemMeta}>
              {t(o.state === "overdue" ? "schedules.meta.overdue" : "schedules.meta.due", {
                date: short(o.date),
                account: accountName(o.accountId),
              })}
            </div>
          </UnstyledButton>
          <div className={classes.itemAmount} style={{ color: amountColor(o.amount) }}>
            {format(o.amount, o.accountId)}
          </div>
          {o.next && o.scheduleId != null && (
            <div className={classes.itemActions}>
              <Button
                size="xs"
                variant={phone && i !== primary ? "outline" : "filled"}
                onClick={() => onRegister(o)}
                disabled={busy}
              >
                {t("schedules.register")}
              </Button>
              <Button size="xs" variant="default" onClick={() => onSkip(o)} disabled={busy}>
                {t(phone ? "schedules.skipThisOne" : "schedules.skip")}
              </Button>
              <Menu position="bottom-end" withinPortal>
                <Menu.Target>
                  <ActionIcon
                    variant={phone ? "subtle" : "default"}
                    color={phone ? "gray" : undefined}
                    size={phone ? 44 : 30}
                    ml="auto"
                    aria-label={t("schedules.more")}
                  >
                    <IconDots size={15} />
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item onClick={() => onOpen(o)}>{t("schedules.changeFirst")}</Menu.Item>
                  <Menu.Item onClick={() => onEditSchedule(o)}>
                    {t("schedules.editSchedule")}
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            </div>
          )}
        </div>
      ))}
      {showNextUp && upcoming.length > 0 && (
        <>
          <div className={classes.sideHeading}>{t("schedules.nextUp")}</div>
          {upcoming.map((o) => (
            <OccurrenceRow
              key={occurrenceKey(o)}
              o={o}
              format={format}
              meta={upcomingMeta(o)}
              onOpen={onOpen}
              quiet
              upcoming
            />
          ))}
        </>
      )}
    </div>
  );
}
