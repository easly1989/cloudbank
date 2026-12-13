import { ActionIcon } from "@mantine/core";
import { IconPinnedOff } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useId, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import {
  type DashboardPin,
  getBalanceReport,
  getBudgetReport,
  listCategories,
  listGoals,
} from "../../../api/client";
import { useChartColors } from "../../../chartPalette";
import { formatMinor } from "../../../money";
import { useToday } from "../../../useToday";
import { Chart } from "../../Chart";
import { daysLeft } from "../../../pages/budget/budgetList";
import { periodName } from "../../reports/reportContext";
import { baseFmt } from "../../reports/reportUtils";
import { monthRange } from "../attention";
import { dashboardBalancesQuery } from "../dashboardQueries";
import { MAX_PINS } from "../pins";
import { useReportHeadline } from "../reportHeadline";
import { pinsQuery, useUnpin } from "../usePin";
import { lastTwelveMonths, sparkOption } from "./accountSpark";
import classes from "./PinBand.module.css";

const pct = (share: number) => `${Math.min(100, Math.max(0, share * 100))}%`;

/** Why a card has no item: still read, the read failed, or it is gone. */
type Missing = "loading" | "error" | "gone";
const missing = (q: { isPending: boolean; isError: boolean }): Missing =>
  q.isPending ? "loading" : q.isError ? "error" : "gone";

/**
 * Mine (#903): what the user pinned from Accounts, Budget, Goals and Reports,
 * under the month's figures, each small with a link back to it. Absent with
 * no pins. Each card reads what its page reads, under the same keys.
 */
export function PinBand({ walletId }: { walletId: number }) {
  const { t } = useTranslation();
  const id = useId();
  const pins = useQuery(pinsQuery(walletId));
  const unpin = useUnpin(walletId);
  if (!pins.data || pins.data.length === 0) return null;
  return (
    <section className={classes.band} aria-labelledby={id} data-testid="pin-band">
      <div className={classes.head}>
        <h2 id={id} className={classes.title}>
          {t("dashboard.pins.title")}
        </h2>
        <span className={classes.hint}>
          {t("dashboard.pins.count", { n: pins.data.length, max: MAX_PINS })}
        </span>
      </div>
      <div className={classes.grid}>
        {pins.data.map((p) => (
          <PinCardFor key={p.id} walletId={walletId} pin={p} onUnpin={() => unpin.mutate(p.id)} />
        ))}
      </div>
    </section>
  );
}

interface CardProps {
  walletId: number;
  pin: DashboardPin;
  onUnpin: () => void;
}

function PinCardFor(props: CardProps) {
  switch (props.pin.kind) {
    case "account":
      return <AccountPin {...props} />;
    case "budget":
      return <BudgetPin {...props} />;
    case "goal":
      return <GoalPin {...props} />;
    case "report":
      return <ReportPin {...props} />;
  }
}

function AccountPin({ walletId, pin, onUnpin }: CardProps) {
  const { t } = useTranslation();
  const colors = useChartColors();
  const { from, to } = useMemo(() => lastTwelveMonths(), []);
  const balances = useQuery({ ...dashboardBalancesQuery(walletId), throwOnError: false });
  // The accounts section's key: one call for every account's line.
  const report = useQuery({
    queryKey: ["balance", walletId, "month", "all", from, to],
    queryFn: () => getBalanceReport(walletId, "month", [], from, to),
    enabled: walletId > 0,
    throwOnError: false,
  });
  const a = balances.data?.accounts.find((x) => x.id === pin.accountId);
  const values = report.data?.series.find((s) => s.accountId === pin.accountId)?.values ?? [];
  if (!a) return <PinCard kind="account" missing={missing(balances)} onUnpin={onUnpin} />;
  const negative = a.today < 0;
  return (
    <PinCard
      kind="account"
      name={a.name}
      to={`/transactions?account=${a.id}`}
      figure={formatMinor(a.today, a.currency)}
      negative={negative}
      viz={
        values.length > 1 && <Chart option={sparkOption(values, 0, negative, colors)} height={32} />
      }
      caption={t("dashboard.pins.lastYear")}
      onUnpin={onUnpin}
    />
  );
}

function BudgetPin({ walletId, pin, onUnpin }: CardProps) {
  const { t } = useTranslation();
  const today = useToday();
  const { from, to } = monthRange();
  const categories = useQuery({
    queryKey: ["categories", walletId],
    queryFn: () => listCategories(walletId),
    enabled: walletId > 0,
    throwOnError: false,
  });
  // The month's figures' key: the budget is asked once.
  const budget = useQuery({
    queryKey: ["budgetReport", walletId, from, to],
    queryFn: () => getBudgetReport(walletId, from, to),
    enabled: walletId > 0,
    throwOnError: false,
  });
  const c = categories.data?.find((x) => x.id === pin.categoryId);
  if (!c) return <PinCard kind="budget" missing={missing(categories)} onUnpin={onUnpin} />;
  const parent = c.parentId ? categories.data?.find((x) => x.id === c.parentId)?.name : undefined;
  const row = budget.data?.rows.find((r) => r.categoryId === c.id);
  const cur = budget.data?.currency;
  const spent = row ? Math.abs(row.actual) : 0;
  const plan = row?.budgeted ? Math.abs(row.budget) : 0;
  const over = !!row && !row.isIncome && plan > 0 && spent > plan;
  const days = daysLeft({ from, to }, today);
  return (
    <PinCard
      kind="budget"
      name={parent ? `${parent} › ${c.name}` : c.name}
      to="/budget"
      figure={cur ? formatMinor(spent, cur) : "—"}
      viz={
        plan > 0 && (
          <span className={classes.track}>
            <i className={over ? classes.hot : undefined} style={{ width: pct(spent / plan) }} />
          </span>
        )
      }
      caption={
        !budget.data
          ? undefined
          : plan > 0 && cur
            ? `${t("dashboard.base.figures.of", { amount: formatMinor(plan, cur) })}${
                days == null
                  ? ""
                  : ` · ${days === 0 ? t("budget.lastDay") : t("budget.daysToGo", { count: days })}`
              }`
            : t("dashboard.pins.noBudget")
      }
      onUnpin={onUnpin}
    />
  );
}

function GoalPin({ walletId, pin, onUnpin }: CardProps) {
  const { t } = useTranslation();
  const balances = useQuery({ ...dashboardBalancesQuery(walletId), throwOnError: false });
  const goals = useQuery({
    queryKey: ["goals", walletId],
    queryFn: () => listGoals(walletId),
    enabled: walletId > 0,
    throwOnError: false,
  });
  const g = goals.data?.find((x) => x.id === pin.goalId);
  if (!g) return <PinCard kind="goal" missing={missing(goals)} onUnpin={onUnpin} />;
  const fmt = baseFmt(balances.data?.baseCurrency ?? undefined);
  const of = t("goals.ofTarget", { amount: formatMinor(g.targetAmount, fmt) });
  const reached = g.saved >= g.targetAmount;
  return (
    <PinCard
      kind="goal"
      name={g.name}
      to="/goals"
      figure={formatMinor(g.saved, fmt)}
      viz={
        <span className={classes.track}>
          <i
            className={reached ? classes.done : undefined}
            style={{ width: pct(g.targetAmount > 0 ? g.saved / g.targetAmount : 0) }}
          />
        </span>
      }
      caption={
        g.closedOn
          ? `${t("dashboard.pins.closed")} · ${of}`
          : reached
            ? `${t("dashboard.pins.reached")} · ${of}`
            : of
      }
      onUnpin={onUnpin}
    />
  );
}

function ReportPin({ walletId, pin, onUnpin }: CardProps) {
  const { t, i18n } = useTranslation();
  const h = useReportHeadline(walletId, pin.report ?? "");
  return (
    <PinCard
      kind="report"
      name={t(`reports.tabs.${h.state.tab}`)}
      to={`/reports?${pin.report ?? ""}`}
      figure={h.figure ?? (h.pending ? undefined : h.failed ? t("dashboard.pins.unread") : "—")}
      negative={h.negative}
      caption={periodName(h.period, t, i18n.language)}
      onUnpin={onUnpin}
    />
  );
}

/**
 * One pin: what kind of item, its name as a link back to it (the whole card
 * is the link), its figure, a small picture and a line of context. An item
 * that is no longer there says so, and can still be unpinned.
 */
function PinCard({
  kind,
  name,
  to,
  figure,
  negative = false,
  viz,
  caption,
  missing = "gone",
  onUnpin,
}: {
  kind: DashboardPin["kind"];
  /** Not blurred in privacy mode, as on the item's own page: amounts are. */
  name?: string;
  to?: string;
  figure?: string;
  negative?: boolean;
  viz?: ReactNode;
  caption?: string;
  /** With no name: why the item is not there. */
  missing?: Missing;
  onUnpin: () => void;
}) {
  const { t } = useTranslation();
  const gone = !name && missing !== "loading";
  const label =
    name ??
    (missing === "error"
      ? t("dashboard.pins.unread")
      : missing === "gone"
        ? t("dashboard.pins.gone")
        : "");
  return (
    <div className={classes.card} data-testid={`pin-${kind}`} data-gone={gone || undefined}>
      <div className={classes.top}>
        <span className={classes.kind}>{t(`dashboard.pins.kind.${kind}`)}</span>
        <ActionIcon
          variant="subtle"
          color="gray"
          className={classes.unpin}
          aria-label={t("dashboard.pins.unpinNamed", {
            name: label || t(`dashboard.pins.kind.${kind}`),
          })}
          onClick={onUnpin}
        >
          <IconPinnedOff size={16} />
        </ActionIcon>
      </div>
      {to && name ? (
        <Link to={to} className={`${classes.name} ${classes.cover}`} data-truncate-ok>
          {name}
        </Link>
      ) : (
        <span className={classes.name} data-truncate-ok>
          {label}
        </span>
      )}
      {figure && (
        <span className={`${classes.figure} ${negative ? classes.neg : ""}`} data-cb-sensitive>
          {figure}
        </span>
      )}
      {viz && (
        <span className={classes.viz} aria-hidden="true" data-cb-sensitive>
          {viz}
        </span>
      )}
      {caption && (
        <span className={classes.caption} data-cb-sensitive={kind !== "report" || undefined}>
          {caption}
        </span>
      )}
    </div>
  );
}
