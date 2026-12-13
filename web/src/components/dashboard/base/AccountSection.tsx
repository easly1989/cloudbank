import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { listTransactions } from "../../../api/client";
import { formatMinor } from "../../../money";
import { useToday } from "../../../useToday";
import { dashboardBalancesQuery } from "../dashboardQueries";
import added from "./AddedSections.module.css";
import classes from "./base.module.css";
import type { SectionProps } from "./BaseDashboard";
import lists from "./ListSections.module.css";
import { categoryOf, shortDay } from "./listModel";
import { Section, SectionEmpty } from "./Section";
import { chosenId } from "./sections";

const ROWS = 5;
// The register lists future rows first; enough of them to find five up to today.
const PAGE = 20;

/** One account (#902): the account the user chose, its balance and its latest transactions. */
export function AccountSection({ walletId, config }: SectionProps) {
  const { t, i18n } = useTranslation();
  const today = useToday();
  const id = chosenId(config, "accountId");
  const balances = useQuery(dashboardBalancesQuery(walletId));
  const account = balances.data?.accounts.find((a) => a.id === id && !a.closed);
  const rowsQ = useQuery({
    // Under "register": refreshed by every save that refreshes the register.
    queryKey: ["register", walletId, "dashboardAccount", id, PAGE],
    queryFn: () => listTransactions(walletId, id!, PAGE),
    enabled: walletId > 0 && account != null,
  });

  if (!account) {
    return (
      <Section title={t("dashboard.base.account.title")} testId="base-account">
        {balances.isPending ? (
          <div className={added.skeleton} />
        ) : (
          <SectionEmpty>
            {t(id == null ? "dashboard.base.account.choose" : "dashboard.base.account.gone")}
          </SectionEmpty>
        )}
      </Section>
    );
  }

  const rows = (rowsQ.data?.transactions ?? []).filter((r) => r.date <= today).slice(0, ROWS);
  return (
    <Section
      title={<span data-cb-sensitive>{account.name}</span>}
      link={{ to: `/transactions?account=${account.id}`, label: t("dashboard.base.latest.open") }}
      testId="base-account"
    >
      <div className={added.big}>
        <span className={`${added.figure} ${account.today < 0 ? added.neg : ""}`} data-cb-sensitive>
          {formatMinor(account.today, account.currency)}
        </span>
        <span data-cb-sensitive>
          {t("register.future")}: {formatMinor(account.future, account.currency)}
        </span>
      </div>
      {rowsQ.isSuccess && rows.length === 0 ? (
        <SectionEmpty>{t("dashboard.base.latest.empty")}</SectionEmpty>
      ) : (
        rows.map((r) => {
          return (
            <div key={r.id} className={classes.line}>
              <span className={classes.date}>{shortDay(r.date, i18n.language)}</span>
              <span className={classes.name}>
                <span data-cb-sensitive className={lists.primary}>
                  {r.payeeName || r.memo || t("dashboard.base.latest.noPayee")}
                </span>
                <span data-cb-sensitive>{categoryOf(r, t).text}</span>
              </span>
              <span
                data-cb-sensitive
                className={`${classes.amount} ${r.amount < 0 ? classes.neg : r.amount > 0 ? classes.pos : ""}`}
              >
                {formatMinor(r.amount, account.currency)}
              </span>
            </div>
          );
        })
      )}
    </Section>
  );
}
