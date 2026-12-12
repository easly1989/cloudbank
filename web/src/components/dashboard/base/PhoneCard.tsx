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
 *
 * The data lists (#925) put other things in the same two lines: a figure that
 * is not an amount (a rule's count, a rate) and buttons of their own on the
 * second line (▶ and ⋯, Use it). With `actions` the first line's name is the
 * button and covers the whole card, so a tap anywhere still opens it and the
 * buttons stay buttons, not nested in another.
 */
export function PhoneCard({
  to,
  onClick,
  icon,
  who,
  amount,
  currency,
  figure,
  aside,
  actions,
  wrap = false,
  className,
  children,
}: {
  to?: string;
  onClick?: () => void;
  /** Before the payee: where the row stands. */
  icon?: ReactNode;
  who?: ReactNode;
  /** Coloured as money: red out, green in. */
  amount?: number;
  /** The amount's currency; without it, or a figure, the amount is a dash. */
  currency?: MoneyFormat;
  /** What the first line's right shows instead, already written. */
  figure?: ReactNode;
  /** On the second line's right: a schedule's next date. */
  aside?: ReactNode;
  /** Buttons on the second line's right, beside the card's own. */
  actions?: ReactNode;
  /** The first line wraps instead of ending in "…" (a rule's sentence). */
  wrap?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const text = figure ?? (currency && amount != null ? formatMinor(amount, currency) : "—");
  const tone = amount != null && (currency || figure != null);
  const name = (
    // One line, as the mockup: the whole name is the button's.
    <span className={who ? undefined : reg.noPayee} data-truncate-ok={!wrap || undefined}>
      {who || t("register.noPayee")}
    </span>
  );
  const body = (
    <span className={reg.rowBody}>
      <span className={reg.l1}>
        <span className={wrap ? `${reg.payee} ${reg.wrap}` : reg.payee} data-cb-sensitive>
          {icon}
          {actions ? (
            <UnstyledButton type="button" onClick={onClick} className={reg.cover}>
              {name}
            </UnstyledButton>
          ) : (
            name
          )}
        </span>
        <span
          className={reg.amount}
          style={tone ? { color: amountColor(amount as number) } : undefined}
          data-cb-sensitive
        >
          {text}
        </span>
      </span>
      <span className={reg.l2}>
        {/* Two lines at most, as the mockup; the whole line is where it leads. */}
        <span className={reg.x} data-truncate-ok>
          {children}
        </span>
        {aside && <span className={reg.aside}>{aside}</span>}
        {actions && <span className={reg.actions}>{actions}</span>}
      </span>
    </span>
  );
  const rowClass = className ? `${reg.row} ${className}` : reg.row;
  if (actions) return <div className={`${rowClass} ${reg.covered}`}>{body}</div>;
  return to ? (
    <UnstyledButton component={Link} to={to} className={rowClass}>
      {body}
    </UnstyledButton>
  ) : (
    <UnstyledButton type="button" onClick={onClick} className={rowClass}>
      {body}
    </UnstyledButton>
  );
}
