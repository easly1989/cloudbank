import { useMediaQuery } from "@mantine/hooks";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { getBalanceReport } from "../../../api/client";
import { toCivilDate } from "../../../civilDate";
import { formatMinor } from "../../../money";
import { dashboardBalancesQuery } from "../dashboardQueries";
import classes from "./AccountsSection.module.css";
import type { SectionProps } from "./BaseDashboard";
import { SPARK_HEIGHT, sparklinePoints } from "./listModel";
import { Section, SectionEmpty } from "./Section";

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
          {accounts.map((a) => {
            const spark = sparklinePoints(series.get(a.id) ?? [], sparkWidth);
            const negative = a.today < 0;
            return (
              <div key={a.id} className={classes.row}>
                <span className={classes.name}>
                  <span data-cb-sensitive>{a.name}</span>
                  <span className={classes.type}>{t(`accounts.types.${a.type}`)}</span>
                </span>
                <svg
                  viewBox={`0 0 ${sparkWidth} ${SPARK_HEIGHT}`}
                  width={sparkWidth}
                  height={SPARK_HEIGHT}
                  className={`${classes.spark} ${negative ? classes.negative : ""}`}
                  aria-hidden="true"
                  data-cb-sensitive
                >
                  {spark && (
                    <>
                      <polyline points={spark.points} className={classes.line} />
                      <circle cx={spark.end.x} cy={spark.end.y} r={2.5} className={classes.dot} />
                    </>
                  )}
                </svg>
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
