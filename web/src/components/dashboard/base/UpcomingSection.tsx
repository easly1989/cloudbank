import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { listSchedules, listTemplates } from "../../../api/client";
import { todayCivil } from "../../../civilDate";
import { formatMinor } from "../../../money";
import { dashboardBalancesQuery } from "../dashboardQueries";
import classes from "./base.module.css";
import type { SectionProps } from "./BaseDashboard";
import lists from "./ListSections.module.css";
import { nextOccurrences, shortDay } from "./listModel";
import { Section, SectionEmpty } from "./Section";

const LIMIT = 5;

export function UpcomingSection({ walletId }: SectionProps) {
  const { t, i18n } = useTranslation();
  const today = useMemo(() => todayCivil(), []);
  const schedulesQ = useQuery({
    queryKey: ["schedules", walletId],
    queryFn: () => listSchedules(walletId),
    enabled: walletId > 0,
  });
  // A schedule's account is its template's.
  const templatesQ = useQuery({
    queryKey: ["templates", walletId],
    queryFn: () => listTemplates(walletId),
    enabled: walletId > 0,
  });
  const balances = useQuery(dashboardBalancesQuery(walletId));

  const rows = useMemo(() => nextOccurrences(schedulesQ.data ?? [], LIMIT), [schedulesQ.data]);
  const accountOf = useMemo(() => {
    const byId = new Map((balances.data?.accounts ?? []).map((a) => [a.id, a]));
    return new Map(
      (templatesQ.data ?? []).map((tp) => [
        tp.id,
        tp.accountId ? byId.get(tp.accountId) : undefined,
      ]),
    );
  }, [templatesQ.data, balances.data]);

  return (
    <Section
      title={t("dashboard.base.upcoming.title")}
      link={{ to: "/schedules", label: t("dashboard.base.upcoming.open") }}
      testId="base-upcoming"
    >
      {schedulesQ.isSuccess && rows.length === 0 ? (
        <SectionEmpty>{t("dashboard.base.upcoming.empty")}</SectionEmpty>
      ) : (
        rows.map((s) => {
          const account = accountOf.get(s.templateId);
          // The amount is in its account's currency: without the account, none is shown.
          const fmt = account?.currency;
          const late = s.nextDue < today;
          return (
            <div key={s.id} className={classes.line}>
              <span className={classes.date}>{shortDay(s.nextDue, i18n.language)}</span>
              <span className={classes.name}>
                <span data-cb-sensitive className={lists.primary}>
                  {s.payeeName || s.templateName || t("schedules.untitled")}
                </span>
                {(late || account) && (
                  <span>
                    {late && <b className={classes.late}>{t("dashboard.base.upcoming.late")}</b>}
                    {late && account && " · "}
                    {account && <span data-cb-sensitive>{account.name}</span>}
                  </span>
                )}
              </span>
              {fmt && (
                <span
                  data-cb-sensitive
                  className={`${classes.amount} ${s.templateAmount < 0 ? classes.neg : s.templateAmount > 0 ? classes.pos : ""}`}
                >
                  {formatMinor(s.templateAmount, fmt)}
                </span>
              )}
            </div>
          );
        })
      )}
    </Section>
  );
}
