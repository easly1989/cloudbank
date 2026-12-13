import { useQuery } from "@tanstack/react-query";
import type { EChartsOption } from "echarts";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { getTrend, listCategories } from "../../../api/client";
import { useChartColors } from "../../../chartPalette";
import { toCivilDate } from "../../../civilDate";
import { formatAxisMinor, formatMinor } from "../../../money";
import { useToday } from "../../../useToday";
import { Chart } from "../../Chart";
import classes from "./AddedSections.module.css";
import type { SectionProps } from "./BaseDashboard";
import { Section, SectionEmpty } from "./Section";
import { chosenId } from "./sections";
import { civilLabel } from "./sectionCharts";

const MONTHS = 12;
const HEIGHT = 180;

/** One category (#902): what went through the chosen category, month by month, over the last twelve. */
export function CategorySection({ walletId, config }: SectionProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const colors = useChartColors();
  const today = useToday();
  const id = chosenId(config, "categoryId");
  const categoriesQ = useQuery({
    queryKey: ["categories", walletId],
    queryFn: () => listCategories(walletId),
    enabled: walletId > 0,
  });
  const category = categoriesQ.data?.find((c) => c.id === id);
  const { from, to } = useMemo(() => {
    const now = new Date();
    return {
      from: toCivilDate(new Date(now.getFullYear(), now.getMonth() - (MONTHS - 1), 1)),
      to: toCivilDate(now),
    };
  }, []);
  const params = useMemo(
    () => ({ from, to, categoryId: String(id ?? 0), transfers: "none" }),
    [from, to, id],
  );
  const q = useQuery({
    queryKey: ["trend", walletId, "month", "none", params],
    queryFn: () => getTrend(walletId, "month", "none", params),
    enabled: walletId > 0 && category != null,
  });
  const base = q.data?.currency ?? undefined;
  const buckets = useMemo(() => q.data?.buckets ?? [], [q.data]);
  // An expense category shows what went out, an income one what came in; a
  // refund larger than the month's spending shows below the line.
  const values = useMemo(() => {
    const raw = q.data?.series[0]?.values ?? [];
    return buckets.map((_, i) => (category?.isIncome ? 1 : -1) * (raw[i] ?? 0));
  }, [q.data, buckets, category]);

  const option = useMemo((): EChartsOption => {
    const month = today.slice(0, 7);
    const money = (v: unknown) => (base ? formatMinor(Number(v) || 0, base) : String(v));
    return {
      grid: { left: 44, right: 8, top: 10, bottom: 28 },
      tooltip: { trigger: "axis", valueFormatter: money },
      xAxis: {
        type: "category",
        data: buckets.map((b) =>
          b === month
            ? `${civilLabel(b, lang, { month: "short" })}, ${t("dashboard.base.cashflow.soFar")}`
            : civilLabel(b, lang, { month: "short", year: "numeric" }),
        ),
        axisTick: { show: false },
        axisLabel: {
          fontSize: 11,
          hideOverlap: true,
          formatter: (_: string, i: number) => civilLabel(buckets[i], lang, { month: "short" }),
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
        {
          name: category?.name ?? "",
          type: "bar",
          barMaxWidth: 14,
          itemStyle: {
            color: category?.isIncome ? colors.in : colors.out,
            borderRadius: [2, 2, 0, 0],
          },
          data: values.map((v, i) => ({
            value: v,
            partial: buckets[i] === month,
            itemStyle: buckets[i] === month ? { opacity: 0.45 } : undefined,
          })),
        },
      ],
    };
  }, [buckets, values, base, colors, lang, t, today, category]);

  if (!category) {
    return (
      <Section title={t("dashboard.base.category.title")} testId="base-category">
        {categoriesQ.isPending ? (
          <div className={classes.skeleton} />
        ) : (
          <SectionEmpty>
            {t(id == null ? "dashboard.base.category.choose" : "dashboard.base.category.gone")}
          </SectionEmpty>
        )}
      </Section>
    );
  }
  const head = {
    title: <span data-cb-sensitive>{category.name}</span>,
    hint: t(
      category.isIncome ? "dashboard.base.category.hintIncome" : "dashboard.base.category.hint",
      {
        months: MONTHS,
      },
    ),
    testId: "base-category",
  };
  if (q.isPending) {
    return (
      <Section {...head}>
        <div className={classes.skeleton} style={{ height: HEIGHT }} />
      </Section>
    );
  }
  if (!base || values.every((v) => v === 0)) {
    return (
      <Section {...head}>
        <SectionEmpty>{t("dashboard.base.category.empty", { months: MONTHS })}</SectionEmpty>
      </Section>
    );
  }
  // The months that are over: their average, without the one still running.
  const done = values.filter((_, i) => buckets[i] < today.slice(0, 7));
  const average = done.length > 0 ? Math.round(done.reduce((s, v) => s + v, 0) / done.length) : 0;
  return (
    <Section {...head}>
      <div data-cb-sensitive>
        <Chart
          option={option}
          height={HEIGHT}
          label={t("dashboard.base.category.chartLabel", {
            name: category.name,
            from: civilLabel(buckets[0], lang, { month: "long", year: "numeric" }),
            to: civilLabel(buckets[buckets.length - 1], lang, { month: "long", year: "numeric" }),
          })}
        />
      </div>
      <div className={classes.legend}>
        <span data-cb-sensitive>
          {t("dashboard.base.category.average", { amount: formatMinor(average, base) })}
        </span>
      </div>
    </Section>
  );
}
