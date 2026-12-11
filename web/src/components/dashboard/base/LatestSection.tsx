import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { useToday } from "../../../useToday";

import { listLatestTransactions } from "../../../api/client";
import { useDateFormat } from "../../../dates";
import { formatMinor } from "../../../money";
import reg from "../../../pages/RegisterPhone.module.css";
import { dashboardBalancesQuery } from "../dashboardQueries";
import classes from "./base.module.css";
import type { SectionProps } from "./BaseDashboard";
import lists from "./ListSections.module.css";
import { shortDay } from "./listModel";
import { PhoneCard } from "./PhoneCard";
import { Section, SectionEmpty } from "./Section";

const LIMIT = 5;

export function LatestSection({ walletId, phone = false }: SectionProps) {
  const { t, i18n } = useTranslation();
  const fmtDate = useDateFormat();
  const today = useToday();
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
      phone={phone}
    >
      {latestQ.isSuccess && rows.length === 0 ? (
        <SectionEmpty>{t("dashboard.base.latest.empty")}</SectionEmpty>
      ) : phone ? (
        rows.map((r) => {
          const account = accounts.get(r.accountId);
          const transfer = r.transferId != null;
          const uncategorised = !transfer && !r.isSplit && !r.categoryName;
          const category = transfer
            ? t("transfers.transfer")
            : r.isSplit
              ? t("transactions.split")
              : (r.categoryName ?? t("register.needsCategory"));
          const who = transfer
            ? accounts.get(r.transferAccountId ?? 0)?.name
            : r.payeeName || r.memo;
          return (
            <PhoneCard
              key={r.id}
              to={`/transactions?account=${r.accountId}&txn=${r.id}`}
              who={who}
              amount={r.amount}
              currency={account?.currency}
            >
              {fmtDate(r.date)}
              {account && <span data-cb-sensitive>{` · ${account.name}`}</span>}
              {" · "}
              <span className={reg.category} data-attention={uncategorised || undefined}>
                {category}
              </span>
            </PhoneCard>
          );
        })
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
