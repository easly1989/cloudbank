import { useQuery } from "@tanstack/react-query";
import type { EChartsOption } from "echarts";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { getCashflowForecast, listAccounts } from "../../../api/client";
import { useAuth } from "../../../auth/AuthProvider";
import { useChartColors } from "../../../chartPalette";
import { formatMinor } from "../../../money";
import { Chart } from "../../Chart";
import { CHART_MOTION } from "../../chartStyle";
import { pickDefaultAccount } from "../defaultAccount";
import type { SectionProps } from "./BaseDashboard";
import classes from "./ForecastSection.module.css";
import { Section, SectionEmpty } from "./Section";
import { civilLabel } from "./sectionCharts";

const DAYS = 30;
// E1's frame: 130 px tall, 8 px in at the sides, the line between 20 px from
// the top and the day labels.
const HEIGHT = 130;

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

  const colors = useChartColors();
  const dates = useMemo(() => q.data?.dates ?? [], [q.data]);
  const balances = useMemo(() => q.data?.balances ?? [], [q.data]);
  const currency = q.data?.currency;
  const lowest = balances.indexOf(Math.min(...balances));
  const last = balances.length - 1;
  const day = (d: string) => civilLabel(d, lang, { day: "numeric", month: "short" });

  const option = useMemo((): EChartsOption => {
    const mid = Math.floor(last / 2);
    return {
      grid: { left: 8, right: 8, top: 20, bottom: 26 },
      tooltip: {
        trigger: "axis",
        valueFormatter: (v) => (currency ? formatMinor(Number(v) || 0, currency) : String(v)),
      },
      xAxis: {
        type: "category",
        boundaryGap: false,
        data: dates.map((d) => civilLabel(d, lang, { day: "numeric", month: "short" })),
        axisTick: { show: false },
        axisLabel: {
          fontSize: 11,
          interval: (i: number) => i === 0 || i === mid || i === last,
          alignMinLabel: "left",
          alignMaxLabel: "right",
        },
      },
      // Room under the lowest day, so the line never sits on the axis.
      yAxis: {
        type: "value",
        show: false,
        scale: true,
        min: (r) => r.min - (r.max - r.min) * 0.15,
      },
      series: [
        {
          name: account?.name ?? "",
          type: "line",
          step: "end",
          symbol: "none",
          data: balances,
          lineStyle: { color: colors.accent, width: 2 },
          itemStyle: { color: colors.accent },
          areaStyle: { origin: "start" },
        },
        {
          // The lowest day and the last, once the line is drawn.
          type: "line",
          symbol: "circle",
          symbolSize: 7,
          lineStyle: { width: 0 },
          tooltip: { show: false },
          silent: true,
          animationDelay: CHART_MOTION.line,
          data: balances.map((v, i) =>
            i === lowest
              ? { value: v, itemStyle: { color: colors.attention } }
              : i === last
                ? { value: v, itemStyle: { color: colors.accent } }
                : null,
          ),
        },
      ],
    };
  }, [dates, balances, currency, lowest, last, colors, lang, account?.name]);

  const title = t("dashboard.base.forecast.title");
  const testId = "base-forecast";
  if (accountsQ.isPending || (account && q.isPending)) {
    return (
      <Section title={title} testId={testId}>
        <div className={classes.skeleton} />
      </Section>
    );
  }
  if (!account || !currency || balances.length === 0) {
    return (
      <Section title={title} testId={testId}>
        <SectionEmpty>{t("dashboard.base.forecast.empty")}</SectionEmpty>
      </Section>
    );
  }

  const lowDate = day(dates[lowest]);
  const endDate = day(dates[last]);

  return (
    <Section
      title={title}
      hint={t("dashboard.base.forecast.hint", { account: account.name })}
      testId={testId}
    >
      <div data-cb-sensitive>
        <Chart
          option={option}
          height={HEIGHT}
          label={t("dashboard.base.forecast.chartLabel", {
            account: account.name,
            from: day(dates[0]),
            to: endDate,
          })}
        />
      </div>
      <div className={classes.facts}>
        <Fact
          label={t("dashboard.base.forecast.today")}
          value={formatMinor(balances[0], currency)}
        />
        <Fact
          label={t("dashboard.base.forecast.lowest", { date: lowDate })}
          value={formatMinor(balances[lowest], currency)}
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
