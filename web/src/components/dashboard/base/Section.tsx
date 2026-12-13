import { type ReactNode, useId } from "react";
import { Trans } from "react-i18next";
import { Link } from "react-router-dom";

import classes from "./base.module.css";
import phoneClasses from "./PhoneDashboard.module.css";

/**
 * One section of the Base dashboard (#814): a heading with either a short hint
 * or a link to the page it comes from, then its content. Flat, no card; on
 * the phone's dashboard (#922) the content is a card under the heading.
 */
export function Section({
  title,
  hint,
  link,
  children,
  testId,
  phone = false,
}: {
  title: ReactNode;
  hint?: string;
  link?: { to: string; label: string };
  children: ReactNode;
  testId?: string;
  phone?: boolean;
}) {
  const id = useId();
  return (
    <section
      className={phone ? phoneClasses.section : classes.section}
      aria-labelledby={id}
      data-testid={testId}
    >
      <div className={phone ? phoneClasses.head : classes.head}>
        <h2 id={id} className={phone ? phoneClasses.title : classes.title}>
          {title}
        </h2>
        {link ? (
          <Link to={link.to} className={phone ? phoneClasses.link : classes.link}>
            {link.label}
          </Link>
        ) : (
          // The card under it says what the hint would.
          hint && !phone && <span className={classes.hint}>{hint}</span>
        )}
      </div>
      {phone ? <div className={phoneClasses.card}>{children}</div> : children}
    </section>
  );
}

/** The line a section shows when it has nothing to show. */
export function SectionEmpty({ children }: { children: ReactNode }) {
  return <p className={classes.empty}>{children}</p>;
}

/**
 * An empty line that sends the reader to the section's settings (#902): its
 * "<edit>Edit sections</edit>" opens the drawer on them.
 */
export function SectionEmptyEdit({ i18nKey, onEdit }: { i18nKey: string; onEdit?: () => void }) {
  return (
    <SectionEmpty>
      <Trans
        i18nKey={i18nKey}
        components={{
          edit: onEdit ? (
            <button type="button" className={classes.emptyLink} onClick={onEdit} />
          ) : (
            <span />
          ),
        }}
      />
    </SectionEmpty>
  );
}
