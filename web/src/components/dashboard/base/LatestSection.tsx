import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { listLatestTransactions } from "../../../api/client";
import { todayCivil } from "../../../civilDate";
import { formatMinor } from "../../../money";
import { dashboardBalancesQuery } from "../dashboardQueries";
import classes from "./base.module.css";
import type { SectionProps } from "./BaseDashboard";
import lists from "./ListSections.module.css";
import { shortDay } from "./listModel";
import { Section, SectionEmpty } from "./Section";

const LIMIT = 5;

export function LatestSection({ walletId }: SectionProps) {
  const { t, i18n } = useTranslation();
  const today = useMemo(() => todayCivil(), []);
  const latestQ = useQuery({
    // Under "register": refreshed with the register, and by every save that refreshes it.
    queryKey: ["register", walletId, "latest", LIMIT],
    queryFn: () => listLatestTransactions(walletId, LIMIT, today),
    enabled: walletId > 0,
  });
  const balances = useQuery(dashboardBalancesQuery(walletId));
  const accounts = useMemo(
    () => new Map((balances.data?.accounts ?? []).map((a) => [a.id, a])),
    [balances.data],
  );
  const rows = latestQ.data?.transactions ?? [];

  return (
    <Section
      title={t("dashboard.base.latest.title")}
      link={{ to: "/transactions", label: t("dashboard.base.latest.open") }}
      testId="base-latest"
    >
      {latestQ.isSuccess && rows.length === 0 ? (
        <SectionEmpty>{t("dashboard.base.latest.empty")}</SectionEmpty>
      ) : (
        rows.map((r) => {
          const account = accounts.get(r.accountId);
          const category = r.isSplit ? t("transactions.split") : r.categoryName;
          return (
            <div key={r.id} className={classes.line}>
              <span className={classes.date}>{shortDay(r.date, i18n.language)}</span>
              <span className={classes.name}>
                <span data-cb-sensitive className={lists.primary}>
                  {r.payeeName || r.memo || t("dashboard.base.latest.noPayee")}
                </span>
                {(category || account) && (
                  <span data-cb-sensitive>
                    {[category, account?.name].filter(Boolean).join(" · ")}
                  </span>
                )}
              </span>
              {account && (
                <span
                  data-cb-sensitive
                  className={`${classes.amount} ${r.amount < 0 ? classes.neg : r.amount > 0 ? classes.pos : ""}`}
                >
                  {formatMinor(r.amount, account.currency)}
                </span>
              )}
            </div>
          );
        })
      )}
    </Section>
  );
}
