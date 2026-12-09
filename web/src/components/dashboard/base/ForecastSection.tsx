import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { getCashflowForecast, listAccounts } from "../../../api/client";
import { useAuth } from "../../../auth/AuthProvider";
import { formatMinor } from "../../../money";
import { pickDefaultAccount } from "../defaultAccount";
import type { SectionProps } from "./BaseDashboard";
import classes from "./ForecastSection.module.css";
import { Section, SectionEmpty } from "./Section";
import { civilLabel, stepLine } from "./sectionCharts";

const DAYS = 30;
// The chart's frame, in viewBox units.
const W = 340;
const H = 130;
const PAD = 8;
const TOP = 20;
const BOTTOM = 100;

/** The next 30 days (#814): the default account's balance with its scheduled transactions applied. */
export function ForecastSection({ walletId, config }: SectionProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { user } = useAuth();
  const accountsQ = useQuery({
    queryKey: ["accounts", walletId],
    queryFn: () => listAccounts(walletId),
    enabled: walletId > 0,
  });
  const accounts = accountsQ.data ?? [];
  const chosen = typeof config?.accountId === "number" ? config.accountId : undefined;
  const account =
    accounts.find((a) => a.id === chosen) ??
    pickDefaultAccount(accounts, user?.preferences?.defaultAccountId);

  // The same call and key as the cash flow forecast widget, so they share it.
  const q = useQuery({
    queryKey: ["cashflow", walletId, account?.id, DAYS],
    queryFn: () => getCashflowForecast(walletId, account!.id, DAYS),
    enabled: walletId > 0 && !!account,
  });

  const title = t("dashboard.base.forecast.title");
  const testId = "base-forecast";
  if (accountsQ.isPending || (account && q.isPending)) {
    return (
      <Section title={title} testId={testId}>
        <div className={classes.skeleton} />
      </Section>
    );
  }
  const dates = q.data?.dates ?? [];
  const balances = q.data?.balances ?? [];
  const currency = q.data?.currency;
  if (!account || !currency || balances.length === 0) {
    return (
      <Section title={title} testId={testId}>
        <SectionEmpty>{t("dashboard.base.forecast.empty")}</SectionEmpty>
      </Section>
    );
  }

  const line = stepLine(balances, W - 2 * PAD, TOP, BOTTOM);
  const last = balances.length - 1;
  const day = (d: string) => civilLabel(d, lang, { day: "numeric", month: "short" });
  const lowDate = day(dates[line.lowest]);
  const endDate = day(dates[last]);

  return (
    <Section
      title={title}
      hint={t("dashboard.base.forecast.hint", { account: account.name })}
      testId={testId}
    >
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className={classes.chart}
        role="img"
        aria-label={t("dashboard.base.forecast.chartLabel", {
          account: account.name,
          from: day(dates[0]),
          to: endDate,
        })}
        data-cb-sensitive
      >
        <line x1={PAD} x2={W - PAD} y1={106} y2={106} className={classes.grid} />
        <g transform={`translate(${PAD} 0)`}>
          <path d={line.path} className={classes.line} />
          <circle
            cx={line.xs[line.lowest]}
            cy={line.ys[line.lowest]}
            r={3.5}
            className={classes.low}
          />
          <circle cx={line.xs[last]} cy={line.ys[last]} r={3.5} className={classes.end} />
        </g>
        <text x={PAD} y={124} textAnchor="start" className={classes.ax}>
          {day(dates[0])}
        </text>
        <text x={W / 2} y={124} textAnchor="middle" className={classes.ax}>
          {day(dates[Math.floor(last / 2)])}
        </text>
        <text x={W - PAD} y={124} textAnchor="end" className={classes.ax}>
          {endDate}
        </text>
      </svg>
      <div className={classes.facts}>
        <Fact
          label={t("dashboard.base.forecast.today")}
          value={formatMinor(balances[0], currency)}
        />
        <Fact
          label={t("dashboard.base.forecast.lowest", { date: lowDate })}
          value={formatMinor(balances[line.lowest], currency)}
        />
        <Fact
          label={t("dashboard.base.forecast.on", { date: endDate })}
          value={formatMinor(balances[last], currency)}
        />
      </div>
    </Section>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className={classes.key}>{label}</div>
      <span className={classes.value} data-cb-sensitive>
        {value}
      </span>
    </div>
  );
}
