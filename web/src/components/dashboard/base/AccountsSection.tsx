import { useMediaQuery } from "@mantine/hooks";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { getBalanceReport } from "../../../api/client";
import { useChartColors } from "../../../chartPalette";
import { formatMinor } from "../../../money";
import { Chart } from "../../Chart";
import { dashboardBalancesQuery } from "../dashboardQueries";
import { lastTwelveMonths, sparkOption } from "./accountSpark";
import classes from "./AccountsSection.module.css";
import type { SectionProps } from "./BaseDashboard";
import { SPARK_HEIGHT } from "./listModel";
import { Section, SectionEmpty } from "./Section";

export function AccountsSection({ walletId }: SectionProps) {
  const { t } = useTranslation();
  const colors = useChartColors();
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
          {accounts.map((a, row) => {
            const values = series.get(a.id) ?? [];
            const negative = a.today < 0;
            return (
              <div key={a.id} className={classes.row}>
                <span className={classes.name}>
                  <span data-cb-sensitive>{a.name}</span>
                  <span className={classes.type}>{t(`accounts.types.${a.type}`)}</span>
                </span>
                <div
                  className={classes.spark}
                  style={{ width: sparkWidth }}
                  aria-hidden="true"
                  data-cb-sensitive
                >
                  {values.length > 1 && (
                    <Chart
                      option={sparkOption(values, row, negative, colors)}
                      height={SPARK_HEIGHT}
                    />
                  )}
                </div>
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
