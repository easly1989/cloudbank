import { useQuery } from "@tanstack/react-query";
import type { EChartsOption } from "echarts";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { useChartColors } from "../../../chartPalette";
import { todayCivil } from "../../../civilDate";
import { formatAxisMinor, formatMinor } from "../../../money";
import { Chart } from "../../Chart";
import { periodTotals } from "../overviewFigureModel";
import { dashboardFlowQuery } from "../dashboardQueries";
import type { SectionProps } from "./BaseDashboard";
import { Section, SectionEmpty } from "./Section";
import classes from "./CashflowSection.module.css";
import { civilLabel, splitMonths } from "./sectionCharts";

// E1's frame: the plot runs from 44 px in to 8 px from the right, 10 px from
// the top to 28 px from the bottom, in a 220 px box.
const HEIGHT = 220;

/** Cash flow (#814): income and spending per month over the last 12, the running month in a lighter tone. */
export function CashflowSection({ walletId, config }: SectionProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const colors = useChartColors();
  const months = typeof config?.months === "number" ? config.months : 12;
  const q = useQuery(dashboardFlowQuery(walletId, months));
  const base = q.data?.baseCurrency ?? undefined;
  const points = useMemo(() => q.data?.incomeExpense ?? [], [q.data]);
  const today = todayCivil();
  const split = useMemo(() => splitMonths(points, today), [points, today]);
  const { complete } = split;
  const short = (m: string) => civilLabel(m, lang, { month: "short" });

  const option = useMemo((): EChartsOption => {
    const { current } = split;
    const thin = Math.ceil(points.length / 14);
    const last = points.length - 1;
    const money = (v: unknown) => (base ? formatMinor(Number(v) || 0, base) : String(v));
    const bar = (name: string, color: string, value: (p: (typeof points)[number]) => number) => ({
      name,
      type: "bar" as const,
      barMaxWidth: 14,
      barGap: "21%",
      itemStyle: { color, borderRadius: [2, 2, 0, 0] },
      data: points.map((p) => ({
        value: value(p),
        partial: p === current,
        itemStyle: p === current ? { opacity: 0.45 } : undefined,
      })),
    });
    return {
      grid: { left: 44, right: 8, top: 10, bottom: 28 },
      tooltip: { trigger: "axis", valueFormatter: money },
      xAxis: {
        type: "category",
        data: points.map((p) =>
          p === current
            ? `${civilLabel(p.month, lang, { month: "short" })}, ${t("dashboard.base.cashflow.soFar")}`
            : civilLabel(p.month, lang, { month: "short" }),
        ),
        axisTick: { show: false },
        // The axis names the running month alone, so it fits a phone; the
        // tooltip keeps its "so far" (#816).
        axisLabel: {
          fontSize: 11,
          interval: (i: number) => i === last || i % thin === 0,
          formatter: (v: string) => v.split(",")[0],
        },
      },
      yAxis: {
        type: "value",
        splitNumber: 3,
        axisLabel: {
          fontSize: 11,
          formatter: (v: number) =>
            base ? formatAxisMinor(v, { ...base, symbol: "" }) : String(v),
        },
      },
      series: [
        bar(t("dashboard.base.cashflow.income"), colors.in, (p) => p.income),
        bar(t("dashboard.base.cashflow.spending"), colors.out, (p) => p.expense),
      ],
    };
  }, [points, split, base, colors, lang, t]);

  const head = {
    title: t("dashboard.base.cashflow.title"),
    hint:
      months === 0
        ? t("dashboard.base.cashflow.hintAll")
        : t("dashboard.base.cashflow.hint", { count: months }),
    testId: "base-cashflow",
  };
  if (q.isPending) {
    return (
      <Section {...head}>
        <div className={classes.skeleton} />
      </Section>
    );
  }
  if (!base || points.every((p) => p.income === 0 && p.expense === 0)) {
    return (
      <Section {...head}>
        <SectionEmpty>{t("dashboard.base.cashflow.empty")}</SectionEmpty>
      </Section>
    );
  }

  const totals = periodTotals(complete);
  const first = complete[0]?.month;
  const last = complete[complete.length - 1]?.month;
  const period = first && last ? `${short(first)}–${short(last)}` : "";
  const kept =
    totals.kept == null
      ? ""
      : ` · ${t("dashboard.base.cashflow.kept", {
          value: totals.kept.toLocaleString(lang, {
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
          }),
        })}`;

  return (
    <Section {...head}>
      <div data-cb-sensitive>
        <Chart
          option={option}
          height={HEIGHT}
          label={t("dashboard.base.cashflow.chartLabel", {
            from: points[0]
              ? civilLabel(points[0].month, lang, { month: "long", year: "numeric" })
              : "",
            to: civilLabel(points[points.length - 1].month, lang, {
              month: "long",
              year: "numeric",
            }),
          })}
        />
      </div>
      <div className={classes.legend}>
        <span>
          <i className={classes.sw} style={{ background: "var(--cb-positive)" }} />
          {t("dashboard.base.cashflow.income")}
        </span>
        <span>
          <i className={classes.sw} style={{ background: "var(--cb-negative)" }} />
          {t("dashboard.base.cashflow.spending")}
        </span>
        {complete.length > 0 && (
          <span data-cb-sensitive>
            {t("dashboard.base.cashflow.summary", {
              period,
              income: formatMinor(totals.earned, base),
              spending: formatMinor(totals.spent, base),
            })}
            {kept}
          </span>
        )}
      </div>
    </Section>
  );
}
