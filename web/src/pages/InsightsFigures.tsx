import { useTranslation } from "react-i18next";

import { amountColor } from "../amountTone";
import type { AIReport } from "../api/ai";
import { Kpi, KpiStrip } from "../components/KpiStrip";
import { formatMinor } from "../money";

/**
 * A report's own figures on a phone (#924, AI insights of #824): what was
 * kept, then what went out and what came in, each over its six-period average
 * (a year has none). The numbers are CloudBank's, the ones the AI was given.
 */
export function InsightsFigures({ report }: { report: AIReport }) {
  const { t } = useTranslation();
  const { figures, avg, currency, kind } = report.basis;
  const money = (minor: number) => formatMinor(minor, currency);
  const avgLabel =
    kind === "yearly" ? null : t(kind === "weekly" ? "insights.why.avgWeek" : "insights.why.avg");
  const sub = (minor: number) => (avgLabel ? `${avgLabel} ${money(minor)}` : undefined);
  return (
    <KpiStrip phoneLead>
      <Kpi
        label={t("insights.why.net")}
        value={money(figures.net)}
        color={amountColor(figures.net)}
        sub={sub(avg.net)}
        subSensitive
        testId="insights-net"
      />
      <Kpi
        label={t("insights.why.expense")}
        value={money(figures.expense)}
        color={amountColor(-figures.expense)}
        sub={sub(avg.expense)}
        subSensitive
      />
      <Kpi
        label={t("insights.why.income")}
        value={money(figures.income)}
        color={amountColor(figures.income)}
        sub={sub(avg.income)}
        subSensitive
      />
    </KpiStrip>
  );
}
