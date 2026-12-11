import { UnstyledButton } from "@mantine/core";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { amountColor } from "../../../amountTone";
import { formatMinor, type MoneyFormat } from "../../../money";
import reg from "../../../pages/RegisterPhone.module.css";

/**
 * One row of the phone dashboard's latest and upcoming lists (#922): the
 * phone register's two-line card (#921), as a link to where the row lives.
 * Payee and amount on the first line; what `children` says on the second,
 * two lines at most.
 */
export function PhoneCard({
  to,
  who,
  amount,
  currency,
  children,
}: {
  to: string;
  who?: string;
  amount: number;
  /** The amount's currency; without it the amount is a dash. */
  currency?: MoneyFormat;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <UnstyledButton component={Link} to={to} className={reg.row}>
      <span className={reg.rowBody}>
        <span className={reg.l1}>
          <span className={reg.payee} data-cb-sensitive>
            <span className={who ? undefined : reg.noPayee}>{who || t("register.noPayee")}</span>
          </span>
          <span
            className={reg.amount}
            style={currency ? { color: amountColor(amount) } : undefined}
            data-cb-sensitive
          >
            {currency ? formatMinor(amount, currency) : "—"}
          </span>
        </span>
        <span className={reg.l2}>
          {/* Two lines at most, as the mockup; the whole line is where it leads. */}
          <span className={reg.x} data-truncate-ok>
            {children}
          </span>
        </span>
      </span>
    </UnstyledButton>
  );
}
