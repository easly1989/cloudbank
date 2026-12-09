import { useMediaQuery } from "@mantine/hooks";
import { useQuery } from "@tanstack/react-query";
import type { EChartsOption } from "echarts";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { getBalanceReport } from "../../../api/client";
import { type ChartColors, useChartColors } from "../../../chartPalette";
import { toCivilDate } from "../../../civilDate";
import { formatMinor } from "../../../money";
import { Chart } from "../../Chart";
import { CHART_MOTION } from "../../chartStyle";
import { dashboardBalancesQuery } from "../dashboardQueries";
import classes from "./AccountsSection.module.css";
import type { SectionProps } from "./BaseDashboard";
import { SPARK_HEIGHT } from "./listModel";
import { Section, SectionEmpty } from "./Section";

/** An account's last twelve months as a step line, its rows 80 ms apart (#815). */
function sparkOption(
  values: number[],
  row: number,
  negative: boolean,
  colors: ChartColors,
): EChartsOption {
  const line = negative ? colors.out : colors.muted;
  const delay = row * 80;
  return {
    grid: { left: 1, right: 4, top: 4, bottom: 4 },
    xAxis: { type: "category", show: false, boundaryGap: false, data: values.map((_, i) => i) },
    yAxis: { type: "value", show: false, scale: true },
    series: [
      {
        type: "line",
        step: "end",
        symbol: "none",
        data: values,
        lineStyle: { color: line, width: 1.5 },
        areaStyle: { origin: "start" },
        animationDelay: delay,
      },
      {
        type: "line",
        symbol: "circle",
        symbolSize: 5,
        lineStyle: { width: 0 },
        animationDelay: delay + CHART_MOTION.line,
        data: values.map((v, i) =>
          i === values.length - 1
            ? { value: v, itemStyle: { color: negative ? colors.out : colors.ink } }
            : null,
        ),
      },
    ],
  };
}

/** The first day of the month 11 months back, and today: twelve monthly buckets. */
function lastTwelveMonths(): { from: string; to: string } {
  const now = new Date();
  return {
    from: toCivilDate(new Date(now.getFullYear(), now.getMonth() - 11, 1)),
    to: toCivilDate(now),
  };
}

export function AccountsSection({ walletId }: SectionProps) {
  const { t } = useTranslation();
  const colors = useChartColors();
  const phone = useMediaQuery("(max-width: 47.99em)");
  const sparkWidth = phone ? 64 : 120;
  const { from, to } = useMemo(() => lastTwelveMonths(), []);
  const balances = useQuery(dashboardBalancesQuery(walletId));
  // One call for every account's series; matched by accountId below.
  const report = useQuery({
    queryKey: ["balance", walletId, "month", "all", from, to],
    queryFn: () => getBalanceReport(walletId, "month", [], from, to),
    enabled: walletId > 0,
  });

  const accounts = useMemo(
    () => (balances.data?.accounts ?? []).filter((a) => !a.closed && !a.noSummary),
    [balances.data],
  );
  const series = useMemo(
    () => new Map((report.data?.series ?? []).map((s) => [s.accountId, s.values])),
    [report.data],
  );
  const base = balances.data?.baseCurrency;
  const total = balances.data?.totals.today;

  return (
    <Section
      title={t("dashboard.base.accounts.title")}
      link={{ to: "/accounts", label: t("dashboard.base.accounts.all") }}
      testId="base-accounts"
    >
      {balances.isSuccess && accounts.length === 0 ? (
        <SectionEmpty>{t("dashboard.base.accounts.empty")}</SectionEmpty>
      ) : (
        <div>
          {accounts.map((a, row) => {
            const values = series.get(a.id) ?? [];
            const negative = a.today < 0;
            return (
              <div key={a.id} className={classes.row}>
                <span className={classes.name}>
                  <span data-cb-sensitive>{a.name}</span>
                  <span className={classes.type}>{t(`accounts.types.${a.type}`)}</span>
                </span>
                <div
                  className={classes.spark}
                  style={{ width: sparkWidth }}
                  aria-hidden="true"
                  data-cb-sensitive
                >
                  {values.length > 1 && (
                    <Chart
                      option={sparkOption(values, row, negative, colors)}
                      height={SPARK_HEIGHT}
                    />
                  )}
                </div>
                <span
                  data-cb-sensitive
                  className={`${classes.balance} ${negative ? classes.neg : ""}`}
                >
                  {formatMinor(a.today, a.currency)}
                </span>
              </div>
            );
          })}
          {accounts.length > 0 && base && total != null && (
            <div className={`${classes.row} ${classes.total}`}>
              <span>{t("dashboard.base.accounts.total")}</span>
              <span />
              <span data-cb-sensitive className={classes.balance}>
                {formatMinor(total, base)}
              </span>
            </div>
          )}
        </div>
      )}
    </Section>
  );
}
