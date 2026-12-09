import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { todayCivil } from "../../../civilDate";
import { formatAxisMinor, formatMinor } from "../../../money";
import { periodTotals } from "../overviewFigureModel";
import { dashboardFlowQuery } from "../dashboardQueries";
import type { SectionProps } from "./BaseDashboard";
import { Section, SectionEmpty } from "./Section";
import classes from "./CashflowSection.module.css";
import { civilLabel, niceTicks, splitMonths } from "./sectionCharts";

// The chart's frame, in viewBox units: the plot runs from x 44 to 752 and from
// y 10 (top gridline) to 192 (zero).
const W = 760;
const H = 220;
const LEFT = 44;
const RIGHT = 752;
const TOP = 10;
const ZERO = 192;
const BAR = 14;
const PAIR_GAP = 3;

/** Cash flow (#814): income and spending per month over the last 12, the running month in a lighter tone. */
export function CashflowSection({ walletId, config }: SectionProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const months = typeof config?.months === "number" ? config.months : 12;
  const q = useQuery(dashboardFlowQuery(walletId, months));
  const base = q.data?.baseCurrency ?? undefined;
  const points = q.data?.incomeExpense ?? [];
  const today = todayCivil();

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

  const { complete, current } = splitMonths(points, today);
  const { ticks, top } = niceTicks(Math.max(...points.map((p) => Math.max(p.income, p.expense))));
  const y = (v: number) => ZERO - (v / top) * (ZERO - TOP);
  const height = (v: number) => (v > 0 ? Math.max(1, ZERO - y(v)) : 0);
  const slot = (RIGHT - LEFT) / points.length;
  const bar = Math.min(BAR, (slot - PAIR_GAP - 4) / 2);
  const thin = Math.ceil(points.length / 14);
  const axisFmt = { ...base, symbol: "" };
  const totals = periodTotals(complete);
  const first = complete[0]?.month;
  const last = complete[complete.length - 1]?.month;
  const short = (m: string) => civilLabel(m, lang, { month: "short" });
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
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className={classes.chart}
        role="img"
        aria-label={t("dashboard.base.cashflow.chartLabel", {
          from: points[0]
            ? civilLabel(points[0].month, lang, { month: "long", year: "numeric" })
            : "",
          to: civilLabel(points[points.length - 1].month, lang, { month: "long", year: "numeric" }),
        })}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line x1={LEFT} x2={RIGHT} y1={y(v)} y2={y(v)} className={classes.grid} />
            <text
              x={LEFT - 6}
              y={y(v) + 4}
              textAnchor="end"
              className={classes.ax}
              data-cb-sensitive
            >
              {formatAxisMinor(v, axisFmt)}
            </text>
          </g>
        ))}
        {points.map((p, i) => {
          const x = LEFT + i * slot + (slot - (2 * bar + PAIR_GAP)) / 2;
          const partial = p === current;
          const tone = partial ? ` ${classes.partial}` : "";
          const label = partial
            ? `${short(p.month)}, ${t("dashboard.base.cashflow.soFar")}`
            : short(p.month);
          return (
            <g key={p.month}>
              <g data-cb-sensitive>
                <rect
                  x={x}
                  y={ZERO - height(p.income)}
                  width={bar}
                  height={height(p.income)}
                  rx={2}
                  className={classes.in + tone}
                />
                <rect
                  x={x + bar + PAIR_GAP}
                  y={ZERO - height(p.expense)}
                  width={bar}
                  height={height(p.expense)}
                  rx={2}
                  className={classes.out + tone}
                />
              </g>
              {(partial || i % thin === 0) && (
                <text
                  x={partial ? RIGHT : x + bar + PAIR_GAP / 2}
                  y={208}
                  textAnchor={partial ? "end" : "middle"}
                  className={classes.ax}
                >
                  {label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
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
