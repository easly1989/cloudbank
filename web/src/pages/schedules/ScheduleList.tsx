import { ActionIcon, Menu, UnstyledButton } from "@mantine/core";
import { IconBell, IconDots, IconRepeat } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";

import type { Schedule, ScheduleOccurrence } from "../../api/client";
import { amountColor, attentionColor } from "../../amountTone";
import { PhoneCard } from "../../components/dashboard/base/PhoneCard";
import type { MoneyFormat } from "../../money";
import { useOccurrenceLabel, useShortDate } from "./labels";
import { OccurrenceIcon } from "./OccurrenceIcon";
import { cadence, isPaid, missingPayee, perYear } from "./scheduleCalendar";
import reg from "../RegisterPhone.module.css";
import classes from "./schedules.module.css";
import { useDateFormat } from "../../dates";

export interface ScheduleActions {
  onEdit: (s: Schedule) => void;
  onRegister: (s: Schedule) => void;
  onSkip: (s: Schedule) => void;
  onDelete: (s: Schedule) => void;
}

/**
 * Every schedule, one row each: what it is, how often it comes round, when it
 * is next due — and, when it has registered ahead, how far — how it registers,
 * and where this month's occurrence stands. A click opens it in the sheet.
 */
export function ScheduleList({
  schedules,
  thisMonth,
  today,
  accountOf,
  format,
  currencyOf,
  phone,
  actions,
}: {
  schedules: Schedule[];
  /** Each schedule's occurrence this month, by schedule id. */
  thisMonth: Map<number, ScheduleOccurrence>;
  today: string;
  accountOf: (s: Schedule) => { id?: number; name: string };
  format: (amount: number, accountId?: number) => string;
  /** An account's money format, for a phone's cards. */
  currencyOf: (accountId?: number) => MoneyFormat;
  phone: boolean;
  actions: ScheduleActions;
}) {
  const { t, i18n } = useTranslation();
  const cellDate = useDateFormat();
  const short = useShortDate();
  const label = useOccurrenceLabel();

  const repeats = (s: Schedule) => {
    const c = cadence(s, i18n.language);
    return t(c.key, c.values);
  };
  // Registered ahead: the last posting is still to come.
  const ahead = (s: Schedule, day = short) =>
    s.lastPosted && s.lastPosted > today
      ? t("schedules.list.aheadTo", { date: day(s.lastPosted) })
      : null;
  const late = (s: Schedule) => s.nextDue < today;
  // Who it pays, or the mark of a schedule still without a payee (#723).
  const payee = (s: Schedule) =>
    missingPayee(s) ? (
      <span style={{ color: attentionColor }}>{t("schedules.list.noPayee")}</span>
    ) : (
      s.payeeName
    );
  // What it adds up to in the next twelve months (#693); a transfer or an ended
  // schedule, nothing.
  const yearly = (s: Schedule, id?: number) =>
    perYear(s) ? t("schedules.list.perYear", { amount: format(perYear(s), id) }) : null;
  const menu = (s: Schedule) => (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <ActionIcon
          variant={phone ? "subtle" : "default"}
          color={phone ? "gray" : undefined}
          size={phone ? 44 : 30}
          aria-label={t("schedules.more")}
          onClick={(e) => e.stopPropagation()}
        >
          <IconDots size={15} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown onClick={(e) => e.stopPropagation()}>
        <Menu.Item onClick={() => actions.onRegister(s)}>{t("schedules.postNow")}</Menu.Item>
        <Menu.Item onClick={() => actions.onSkip(s)}>{t("schedules.skip")}</Menu.Item>
        <Menu.Item onClick={() => actions.onEdit(s)}>{t("schedules.edit")}</Menu.Item>
        <Menu.Divider />
        <Menu.Item color="red" onClick={() => actions.onDelete(s)}>
          {t("schedules.delete")}
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
  const mode = (s: Schedule) => (
    <span className={classes.rowIcon} style={{ color: "var(--mantine-color-dimmed)" }}>
      {s.autoPost ? <IconRepeat size={14} aria-hidden /> : <IconBell size={14} aria-hidden />}
      {s.autoPost ? t("schedules.autoLabel") : t("schedules.remindLabel")}
    </span>
  );
  const month = (s: Schedule) => {
    const o = thisMonth.get(s.id);
    if (!o) return <span className={classes.rowSub}>—</span>;
    return (
      <span
        className={classes.rowIcon}
        style={{
          color:
            o.state === "overdue"
              ? attentionColor
              : isPaid(o)
                ? "var(--mantine-color-dimmed)"
                : undefined,
        }}
      >
        <OccurrenceIcon o={o} size={14} />
        {label(o)}
      </span>
    );
  };

  // The phone (#923, the #824 mockup's All schedules): two-line cards, who
  // and the amount, then how often and the account, the next date on the
  // right. A tap opens the schedule; ⋯ registers or skips without it.
  if (phone) {
    return (
      <div className={`${reg.rows} ${classes.listCard}`} data-testid="schedules-list">
        {schedules.map((s) => {
          const acc = accountOf(s);
          return (
            <div key={s.id} className={classes.withMenu}>
              <PhoneCard
                onClick={() => actions.onEdit(s)}
                who={s.payeeName || s.templateName}
                amount={s.templateAmount}
                currency={currencyOf(acc.id)}
                aside={
                  late(s) ? (
                    <span style={{ color: attentionColor, fontWeight: 600 }}>
                      {t("schedules.state.overdue")}
                    </span>
                  ) : (
                    t("schedules.list.next", { date: cellDate(s.nextDue) })
                  )
                }
              >
                {missingPayee(s) && (
                  <>
                    <span style={{ color: attentionColor, fontWeight: 600 }}>
                      {t("schedules.list.noPayee")}
                    </span>
                    {" · "}
                  </>
                )}
                {[repeats(s), acc.name, ahead(s, cellDate)].filter(Boolean).join(" · ")}
              </PhoneCard>
              {menu(s)}
            </div>
          );
        })}
      </div>
    );
  }

  // A Mode column where every row says the same thing tells nothing (#823);
  // a lone schedule keeps it, or nothing would say how it registers.
  const oneMode =
    schedules.length > 1 && schedules.every((s) => s.autoPost === schedules[0].autoPost);
  const row = oneMode ? `${classes.row} ${classes.rowNoMode}` : classes.row;

  return (
    <div className={`${classes.card} ${classes.scroll}`} data-testid="schedules-list">
      <div className={`${row} ${classes.rowHead}`} role="presentation">
        <div>{t("schedules.list.schedule")}</div>
        <div style={{ textAlign: "end" }}>{t("transactions.amount")}</div>
        <div>{t("schedules.cadenceLabel")}</div>
        <div>{t("schedules.list.nextHead")}</div>
        {!oneMode && <div>{t("schedules.mode")}</div>}
        <div>{t("schedules.list.thisMonth")}</div>
        <div />
      </div>
      {schedules.map((s) => {
        const acc = accountOf(s);
        return (
          // The whole row opens the schedule for a pointer; for the keyboard
          // and a screen reader, its name is the button, so the row's own ⋯
          // is not a control inside another.
          <div key={s.id} className={row} onClick={() => actions.onEdit(s)}>
            <UnstyledButton
              onClick={(e) => {
                e.stopPropagation();
                actions.onEdit(s);
              }}
              style={{ minWidth: 0 }}
            >
              <div style={{ fontWeight: 500 }}>{s.templateName}</div>
              <div className={classes.rowSub}>
                {!s.templateIsTransfer && (
                  <>
                    {payee(s)}
                    {" · "}
                  </>
                )}
                {acc.name}
              </div>
            </UnstyledButton>
            <div className={classes.rowAmount} style={{ color: amountColor(s.templateAmount) }}>
              {format(s.templateAmount, acc.id)}
              {yearly(s, acc.id) && <div className={classes.rowYear}>{yearly(s, acc.id)}</div>}
            </div>
            <div>{repeats(s)}</div>
            <div>
              <div style={{ color: late(s) ? attentionColor : undefined }}>
                {cellDate(s.nextDue)}
              </div>
              {(ahead(s) || late(s)) && (
                <div className={classes.rowSub}>
                  {ahead(s) ?? t("schedules.list.notRegistered")}
                </div>
              )}
            </div>
            {!oneMode && <div>{mode(s)}</div>}
            <div>{month(s)}</div>
            <div>{menu(s)}</div>
          </div>
        );
      })}
    </div>
  );
}
