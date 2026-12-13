import { useQuery } from "@tanstack/react-query";
import type { EChartsOption } from "echarts";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { getBalanceReport } from "../../../api/client";
import { useChartColors } from "../../../chartPalette";
import { toCivilDate } from "../../../civilDate";
import { formatAxisMinor, formatMinor } from "../../../money";
import { Chart } from "../../Chart";
import classes from "./AddedSections.module.css";
import type { SectionProps } from "./BaseDashboard";
import { Section, SectionEmpty } from "./Section";
import { civilLabel } from "./sectionCharts";

const MONTHS = 24;
// The cash flow's frame: the plot 44 px in, in a 220 px box.
const HEIGHT = 220;

/** Net worth over time (#902): every account's balance together, month by month, as a step line. */
export function NetWorthSection({ walletId }: SectionProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const colors = useChartColors();
  const { from, to } = useMemo(() => {
    const now = new Date();
    return {
      from: toCivilDate(new Date(now.getFullYear(), now.getMonth() - (MONTHS - 1), 1)),
      to: toCivilDate(now),
    };
  }, []);
  const q = useQuery({
    queryKey: ["balance", walletId, "month", "all", from, to],
    queryFn: () => getBalanceReport(walletId, "month", [], from, to),
    enabled: walletId > 0,
  });
  const base = q.data?.currency ?? undefined;
  const buckets = useMemo(() => q.data?.buckets ?? [], [q.data]);
  const total = useMemo(() => q.data?.total ?? [], [q.data]);

  const option = useMemo((): EChartsOption => {
    // A label every six months, and the last: five fit beside the axis on a phone.
    const last = buckets.length - 1;
    return {
      grid: { left: 44, right: 8, top: 10, bottom: 28 },
      tooltip: {
        trigger: "axis",
        valueFormatter: (v: unknown) => (base ? formatMinor(Number(v) || 0, base) : String(v)),
      },
      xAxis: {
        type: "category",
        data: buckets.map((b) => civilLabel(b, lang, { month: "long", year: "numeric" })),
        axisTick: { show: false },
        axisLabel: {
          fontSize: 11,
          interval: (i: number) => i === last || (i % 6 === 0 && last - i >= 3),
          hideOverlap: true,
          formatter: (_: string, i: number) =>
            civilLabel(buckets[i], lang, { month: "short", year: "2-digit" }),
        },
      },
      yAxis: {
        type: "value",
        splitNumber: 3,
        scale: true,
        axisLabel: {
          fontSize: 11,
          formatter: (v: number) =>
            base ? formatAxisMinor(v, { ...base, symbol: "" }) : String(v),
        },
      },
      series: [
        {
          name: t("dashboard.base.networth.series"),
          type: "line",
          step: "end",
          symbol: "none",
          areaStyle: {},
          lineStyle: { color: colors.accent, width: 2 },
          itemStyle: { color: colors.accent },
          data: total,
        },
      ],
    };
  }, [buckets, total, base, colors, lang, t]);

  const head = {
    title: t("dashboard.base.networth.title"),
    hint: t("dashboard.base.networth.hint", { months: MONTHS }),
    testId: "base-networth",
  };
  if (q.isPending) {
    return (
      <Section {...head}>
        <div className={classes.skeleton} style={{ height: HEIGHT }} />
      </Section>
    );
  }
  if (!base || buckets.length === 0 || q.data?.series.length === 0) {
    return (
      <Section {...head}>
        <SectionEmpty>{t("dashboard.base.networth.empty")}</SectionEmpty>
      </Section>
    );
  }
  const now = total[total.length - 1] ?? 0;
  const change = now - (total[0] ?? 0);
  const first = civilLabel(buckets[0], lang, { month: "short", year: "numeric" });
  return (
    <Section {...head}>
      <div className={classes.big}>
        <span className={`${classes.figure} ${now < 0 ? classes.neg : ""}`} data-cb-sensitive>
          {formatMinor(now, base)}
        </span>
        <span data-cb-sensitive>
          {t("dashboard.base.networth.since", {
            change: `${change > 0 ? "+" : ""}${formatMinor(change, base)}`,
            month: first,
          })}
        </span>
      </div>
      <div data-cb-sensitive>
        <Chart
          option={option}
          height={HEIGHT}
          label={t("dashboard.base.networth.chartLabel", {
            from: civilLabel(buckets[0], lang, { month: "long", year: "numeric" }),
            to: civilLabel(buckets[buckets.length - 1], lang, { month: "long", year: "numeric" }),
          })}
        />
      </div>
    </Section>
  );
}
