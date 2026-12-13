import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { formatMinor } from "../../../money";
import { useGoalWords } from "../../../pages/goals/goalWords";
import { useToday } from "../../../useToday";
import { baseFmt } from "../../reports/reportUtils";
import { dashboardBalancesQuery } from "../dashboardQueries";
import { useGoalsView } from "../useGoalsView";
import classes from "./AddedSections.module.css";
import type { SectionProps } from "./BaseDashboard";
import { Section, SectionEmpty } from "./Section";

const ROWS = 5;

/** Goals (#902): what is set aside, then each goal under way with its bar and its date. */
export function GoalsSection({ walletId }: SectionProps) {
  const { t } = useTranslation();
  const today = useToday();
  const balances = useQuery(dashboardBalancesQuery(walletId));
  const fmt = baseFmt(balances.data?.baseCurrency ?? undefined);
  const money = (minor: number) => formatMinor(minor, fmt);
  const { view, loaded } = useGoalsView(walletId, fmt.fracDigits);
  const words = useGoalWords(today, money);
  const head = {
    title: t("dashboard.goals"),
    link: { to: "/goals", label: t("dashboard.goalsOpen") },
    testId: "base-goals",
  };

  if (!loaded) {
    return (
      <Section {...head}>
        <div className={classes.skeleton} />
      </Section>
    );
  }
  if (view.open.length === 0) {
    return (
      <Section {...head}>
        <SectionEmpty>{t("dashboard.goalsNone")}</SectionEmpty>
      </Section>
    );
  }
  return (
    <Section {...head}>
      <div className={classes.big}>
        <span>
          <span className={classes.figure} data-cb-sensitive>
            {money(view.saved)}
          </span>{" "}
          {t("dashboard.goalsSetAside", { count: view.count })}
        </span>
        {view.need > 0 && (
          <span data-cb-sensitive>
            {t("dashboard.base.goals.thisMonth", { amount: money(view.need) })}
          </span>
        )}
      </div>
      {view.open.slice(0, ROWS).map((l) => {
        const share = l.targetAmount > 0 ? Math.max(l.saved, 0) / l.targetAmount : 0;
        const due = l.pastDate || l.late;
        return (
          <div key={l.id} className={classes.row}>
            <span data-cb-sensitive>{l.name}</span>
            <span className={classes.mono} data-cb-sensitive>
              {money(l.saved)} {t("goals.ofTarget", { amount: money(l.targetAmount) })}
            </span>
            <span className={classes.track}>
              <i
                className={due ? classes.hot : undefined}
                style={{ width: `${Math.min(100, share * 100)}%` }}
              />
            </span>
            <span className={classes.when}>
              <span className={l.pastDate ? classes.late : undefined}>{words.when(l)}</span>
              {l.need != null && !l.pastDate && (
                <span className={l.late ? classes.late : undefined} data-cb-sensitive>
                  {" · "}
                  {t(l.late ? "goals.needed" : "goals.aMonth", { amount: money(l.need) })}
                </span>
              )}
            </span>
          </div>
        );
      })}
    </Section>
  );
}
