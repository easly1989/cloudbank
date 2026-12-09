import { type ReactNode, useId } from "react";
import { Link } from "react-router-dom";

import classes from "./base.module.css";

/**
 * One section of the Base dashboard (#814): a heading with either a short hint
 * or a link to the page it comes from, then its content. Flat, no card.
 */
export function Section({
  title,
  hint,
  link,
  children,
  testId,
}: {
  title: string;
  hint?: string;
  link?: { to: string; label: string };
  children: ReactNode;
  testId?: string;
}) {
  const id = useId();
  return (
    <section className={classes.section} aria-labelledby={id} data-testid={testId}>
      <div className={classes.head}>
        <h2 id={id} className={classes.title}>
          {title}
        </h2>
        {link ? (
          <Link to={link.to} className={classes.link}>
            {link.label}
          </Link>
        ) : (
          hint && <span className={classes.hint}>{hint}</span>
        )}
      </div>
      {children}
    </section>
  );
}

/** The line a section shows when it has nothing to show. */
export function SectionEmpty({ children }: { children: ReactNode }) {
  return <p className={classes.empty}>{children}</p>;
}
