import { UnstyledButton } from "@mantine/core";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { amountColor } from "../../../amountTone";
import { formatMinor, type MoneyFormat } from "../../../money";
import reg from "../../../pages/RegisterPhone.module.css";

/**
 * One row of the phone dashboard's latest and upcoming lists (#922): the
 * phone register's two-line card (#921), as a link to where the row lives or a
 * button that opens it (#923's schedules). Payee and amount on the first line,
 * after the row's icon when it has one; what `children` says on the second,
 * two lines at most, and `aside` on its right.
 */
export function PhoneCard({
  to,
  onClick,
  icon,
  who,
  amount,
  currency,
  aside,
  children,
}: {
  to?: string;
  onClick?: () => void;
  /** Before the payee: where the row stands. */
  icon?: ReactNode;
  who?: string;
  amount: number;
  /** The amount's currency; without it the amount is a dash. */
  currency?: MoneyFormat;
  /** On the second line's right: a schedule's next date. */
  aside?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const body = (
    <span className={reg.rowBody}>
      <span className={reg.l1}>
        <span className={reg.payee} data-cb-sensitive>
          {icon}
          {/* One line, as the mockup: the whole name is the button's. */}
          <span className={who ? undefined : reg.noPayee} data-truncate-ok>
            {who || t("register.noPayee")}
          </span>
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
        {aside && <span className={reg.aside}>{aside}</span>}
      </span>
    </span>
  );
  return to ? (
    <UnstyledButton component={Link} to={to} className={reg.row}>
      {body}
    </UnstyledButton>
  ) : (
    <UnstyledButton type="button" onClick={onClick} className={reg.row}>
      {body}
    </UnstyledButton>
  );
}
