import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { categoryColor, useChartColors } from "../../../chartPalette";
import { todayCivil } from "../../../civilDate";
import { formatMinor } from "../../../money";
import { dashboardSpendingQuery } from "../dashboardQueries";
import type { SectionProps } from "./BaseDashboard";
import { Section, SectionEmpty } from "./Section";
import classes from "./SpendingSection.module.css";
import { civilLabel } from "./sectionCharts";

const ROWS = 6;

/** Spending (#814): where this month's money went, the largest categories first. */
export function SpendingSection({ walletId, phone = false }: SectionProps) {
  const { t, i18n } = useTranslation();
  const colors = useChartColors();
  const today = todayCivil();
  const q = useQuery(dashboardSpendingQuery(walletId, `${today.slice(0, 8)}01`, today, "category"));
  const base = q.data?.baseCurrency ?? undefined;
  const slices = (q.data?.topCategories ?? []).slice(0, ROWS);
  const month = civilLabel(today.slice(0, 7), i18n.language, { month: "long" });
  const head = {
    title: t("dashboard.base.spending.title", { month }),
    hint: t("dashboard.base.spending.hint"),
    testId: "base-spending",
    phone,
  };

  if (q.isPending) {
    return (
      <Section {...head}>
        <div className={classes.skeleton} />
      </Section>
    );
  }
  if (!base || slices.length === 0) {
    return (
      <Section {...head}>
        <SectionEmpty>{t("dashboard.base.spending.empty")}</SectionEmpty>
      </Section>
    );
  }
  const max = Math.max(...slices.map((s) => s.amount), 1);
  return (
    <Section {...head}>
      <div className={phone ? `${classes.cats} ${classes.inCard}` : classes.cats}>
        {slices.map((s, i) => {
          const color = s.categoryId === 0 ? colors.other : categoryColor(colors, i);
          return (
            <div key={`${s.categoryId}-${s.name}`} className={classes.cat}>
              <i className={classes.dot} style={{ background: color }} />
              <span className={classes.name}>
                {s.categoryId === 0 ? t("dashboard.other") : s.name}
              </span>
              <span className={classes.amount} data-cb-sensitive>
                {formatMinor(s.amount, base)}
              </span>
              <span className={classes.track}>
                <i
                  className={classes.fill}
                  style={{ width: `${(s.amount / max) * 100}%`, background: color }}
                />
              </span>
            </div>
          );
        })}
      </div>
    </Section>
  );
}
