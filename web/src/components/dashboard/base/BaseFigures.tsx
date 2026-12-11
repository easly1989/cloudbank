import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { useToday } from "../../../useToday";

import { getBills, getBudgetReport } from "../../../api/client";
import { formatMagnitude, formatMinor } from "../../../money";
import { Kpi, KpiStrip } from "../../KpiStrip";
import { accountsLabel } from "../../totalsCount";
import { daysLeft } from "../../../pages/budget/budgetList";
import { monthRange } from "../attention";
import { dashboardBalancesQuery, dashboardFlowQuery } from "../dashboardQueries";
import { BreakdownLabel } from "../OverviewFigures";
import { budgetLeft, dueThisMonth, previousMonth, spentComparison } from "./baseFiguresModel";

const DASH = "—";

/**
 * The month's four figures (#814): what the wallet holds today, what the month
 * has spent so far, what is left of its budget and what is still to pay. Each
 * reads its own data and falls back to a dash on its own, so one that cannot
 * load leaves the other three.
 *
 * The queries share their keys with the sidebar, the cash flow section, the
 * budget widget and the attention box, so nothing here is asked twice.
 */
export function BaseFigures({ walletId, phone = false }: { walletId: number; phone?: boolean }) {
  const { t, i18n } = useTranslation();
  // Follows midnight in a tab left open, as the register does.
  const today = useToday();
  const { from, to } = useMemo(() => monthRange(new Date(`${today}T00:00:00`)), [today]);
  const monthName = (ym: string) =>
    new Intl.DateTimeFormat(i18n.language, { month: "long" }).format(
      new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1, 1),
    );

  const balances = useQuery({ ...dashboardBalancesQuery(walletId), throwOnError: false });
  const flow = useQuery({ ...dashboardFlowQuery(walletId, 12), throwOnError: false });
  const budget = useQuery({
    queryKey: ["budgetReport", walletId, from, to],
    queryFn: () => getBudgetReport(walletId, from, to),
    enabled: walletId > 0,
    throwOnError: false,
  });
  const bills = useQuery({
    queryKey: ["bills", walletId],
    queryFn: () => getBills(walletId),
    enabled: walletId > 0,
    throwOnError: false,
  });

  const thisMonth = monthName(today.slice(0, 7));
  const fmt = (v: number, base = balances.data?.baseCurrency) =>
    base ? formatMinor(v, base) : DASH;
  const mag = (v: number, base = balances.data?.baseCurrency) =>
    base ? formatMagnitude(v, base) : DASH;
  const k = (key: string) => `dashboard.base.figures.${key}`;

  // Saldo oggi
  const totals = balances.data?.totals;

  // Speso
  const spent = flow.data ? spentComparison(flow.data.incomeExpense, today) : undefined;
  let spentSub: string | undefined;
  if (spent) {
    const prev = monthName(previousMonth(today));
    if (spent.previous == null) spentSub = t(k("spentSoFar"));
    else {
      const diff = spent.spent - spent.previous;
      spentSub =
        diff === 0
          ? t(k("spentSame"), { month: prev })
          : t(diff < 0 ? k("spentLess") : k("spentMore"), {
              amount: mag(Math.abs(diff)),
              month: prev,
            });
    }
  }

  // Rimasto nel budget
  const left = budget.data ? budgetLeft(budget.data) : null;
  const days = daysLeft({ from, to }, today);
  const budgetBase = budget.data?.currency ?? balances.data?.baseCurrency;

  // Da pagare
  const due = bills.data ? dueThisMonth(bills.data.bills, today) : undefined;
  const dueBase = bills.data?.baseCurrency ?? balances.data?.baseCurrency;

  return (
    <KpiStrip tour="dashboard-figures" phoneLead={phone}>
      <Kpi
        label={
          balances.data?.baseCurrency && totals && balances.data.accounts.length > 0 ? (
            // It opens the accounts the figure adds up, as the classic grid's did (#579).
            <BreakdownLabel
              label={`${t("overview.balanceToday")} · ${accountsLabel(t, balances.data.accounts)}`}
              accounts={balances.data.accounts}
              balance="today"
              total={totals.today}
              base={balances.data.baseCurrency}
            />
          ) : (
            t("overview.balanceToday")
          )
        }
        value={totals ? fmt(totals.today) : DASH}
        color={totals && totals.today < 0 ? "var(--cb-negative)" : undefined}
        testId="base-balance"
        sub={totals ? t(k("reconciled"), { amount: fmt(totals.bank) }) : undefined}
        subSensitive
      />
      <Kpi
        label={t(k("spent"), { month: thisMonth })}
        value={spent ? mag(spent.spent) : DASH}
        testId="base-spent"
        sub={spentSub}
        subSensitive
      />
      <Kpi
        label={left && left.left < 0 ? t("budget.overLabel") : t(k("left"))}
        value={left ? mag(left.left, budgetBase) : DASH}
        color={left && left.left < 0 ? "var(--cb-attention)" : undefined}
        testId="base-left"
        sub={
          !budget.data
            ? undefined
            : !left
              ? t(k("noBudget"))
              : `${t(k("of"), { amount: mag(left.plan, budgetBase) })}${
                  days == null
                    ? ""
                    : ` · ${days === 0 ? t("budget.lastDay") : t("budget.daysToGo", { count: days })}`
                }`
        }
        subSensitive
      />
      <Kpi
        label={t(k("due"), { month: thisMonth })}
        value={due ? mag(due.total, dueBase) : DASH}
        testId="base-due"
        sub={
          due && (
            <>
              {t(k("scheduled"), { count: due.count })}
              {due.late > 0 && (
                <>
                  {" · "}
                  <span style={{ color: "var(--cb-attention)", fontWeight: 600 }}>
                    {t(k("late"), { count: due.late })}
                  </span>
                </>
              )}
            </>
          )
        }
      />
    </KpiStrip>
  );
}
