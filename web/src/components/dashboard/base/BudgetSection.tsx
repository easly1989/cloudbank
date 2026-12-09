import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";

import { getBudgetReport } from "../../../api/client";
import { formatMinor } from "../../../money";
import { monthRange } from "../attention";
import type { SectionProps } from "./BaseDashboard";
import classes from "./BudgetSection.module.css";
import { Section, SectionEmpty } from "./Section";
import { civilLabel, monthElapsed, summariseBudget } from "./sectionCharts";

const pct = (share: number) => `${Math.min(100, Math.max(0, share * 100))}%`;

/** Budget (#814): this month's planned spending against what has gone, and the lines that use most of theirs. */
export function BudgetSection({ walletId }: SectionProps) {
  const { t, i18n } = useTranslation();
  const { from, to } = monthRange();
  // The same query and key as the budget widget and the attention strip.
  const q = useQuery({
    queryKey: ["budgetReport", walletId, from, to],
    queryFn: () => getBudgetReport(walletId, from, to),
    enabled: walletId > 0,
  });
  const head = {
    title: t("dashboard.base.budget.title", {
      month: civilLabel(from.slice(0, 7), i18n.language, { month: "long" }),
    }),
    link: { to: "/budget", label: t("dashboard.base.budget.open") },
    testId: "base-budget",
  };

  if (q.isPending) {
    return (
      <Section {...head}>
        <div className={classes.skeleton} />
      </Section>
    );
  }
  const report = q.data;
  const cur = report?.currency;
  const s = report && summariseBudget(report);
  if (!report || !cur || !s || s.planned === 0) {
    return (
      <Section {...head}>
        <SectionEmpty>
          {t("dashboard.base.budget.empty")}{" "}
          <Link to="/budget">{t("dashboard.base.budget.setUp")}</Link>
        </SectionEmpty>
      </Section>
    );
  }

  const bare = { ...cur, symbol: "" };
  return (
    <Section {...head}>
      <div className={classes.big}>
        <span>
          <span className={classes.spent} data-cb-sensitive>
            {formatMinor(s.spent, cur)}
          </span>{" "}
          {t("dashboard.base.budget.spentOf")}{" "}
          <span data-cb-sensitive>{formatMinor(s.planned, cur)}</span>
        </span>
        <span className={s.over > 0 ? classes.over : undefined}>
          {s.over > 0
            ? t("dashboard.base.budget.over", { count: s.over })
            : t("dashboard.base.budget.noneOver")}
        </span>
      </div>
      <div className={classes.bar} data-cb-sensitive>
        <i style={{ width: pct(s.spent / s.planned) }} />
        <u className={classes.today} style={{ left: pct(monthElapsed(report.today)) }} />
      </div>
      {s.top.map((l) => (
        <div key={l.name} className={classes.row}>
          <span>{l.name}</span>
          <span className={classes.mono} data-cb-sensitive>
            {formatMinor(l.spent, bare)} / {formatMinor(l.planned, cur)}
          </span>
          <span className={classes.line} data-cb-sensitive>
            <i className={l.used > 1 ? classes.hot : undefined} style={{ width: pct(l.used) }} />
          </span>
        </div>
      ))}
      {s.outside.total > 0 && (
        <div className={`${classes.row} ${classes.outside}`}>
          <span>{t("dashboard.base.budget.outside", { names: s.outside.names.join(", ") })}</span>
          <span className={classes.mono} data-cb-sensitive>
            {formatMinor(s.outside.total, cur)}
          </span>
        </div>
      )}
    </Section>
  );
}
