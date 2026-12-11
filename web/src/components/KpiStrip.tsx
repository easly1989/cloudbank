import type { ReactNode } from "react";

import classes from "./KpiStrip.module.css";

/**
 * The figures that answer a page's question, above everything else on it
 * (#813): one card of equal cells split by 1 px rules. Scheduled, Budget,
 * Goals and Reports share it.
 *
 * Each cell is a label saying what the number is, the number in the money
 * face, and a line of context under it; a description list, so a screen
 * reader hears each figure with its name. The first cell leads: its figure,
 * the one that answers the page's question, is larger than the others.
 * Where the card is narrow the cells get smaller; on a phone they go two to
 * a row, an odd last one across the whole row, and on the narrowest phones
 * one to a row.
 *
 * `phoneLead` is the phone's dashboard (#922, Dashboard A of #824): on a
 * phone the lead figure takes the whole first row at 28px and the others pair
 * up at 22px, an odd last one across.
 */
export function KpiStrip({
  children,
  tour,
  phoneLead = false,
}: {
  children: ReactNode;
  tour?: string;
  phoneLead?: boolean;
}) {
  return (
    <div
      className={phoneLead ? `${classes.strip} ${classes.lead}` : classes.strip}
      data-tour={tour}
      data-testid="kpi-strip"
    >
      <dl className={classes.cells}>{children}</dl>
    </div>
  );
}

export function Kpi({
  label,
  value,
  sub,
  color,
  testId,
  sensitive = true,
  subSensitive = false,
}: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  color?: string;
  /** On the figure itself, so a test reads the number and not its context. */
  testId?: string;
  /** Hidden in privacy mode (#626); a count of things is not money. */
  sensitive?: boolean;
  /** The line under the figure carries figures or names of its own, so it is
      hidden with them in privacy mode. */
  subSensitive?: boolean;
}) {
  return (
    <div className={classes.cell}>
      <dt className={classes.label}>{label}</dt>
      <dd
        className={classes.value}
        data-cb-sensitive={sensitive || undefined}
        data-testid={testId}
        style={{ color }}
      >
        {value}
      </dd>
      {sub && (
        <dd className={classes.sub} data-cb-sensitive={subSensitive || undefined}>
          {sub}
        </dd>
      )}
    </div>
  );
}
