import { Anchor, TextInput, UnstyledButton } from "@mantine/core";
import { IconSearch } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import classes from "./listFrame.module.css";

/**
 * The toolbar row of the list pages (#817, C1): the search, the page's
 * filters, and on the right the note on what the figures cover and anything
 * the page adds after it (Categories' Rows / Index). It wraps when narrow. A
 * phone has the search across the width and the filters under it, without the
 * note.
 */
export function ListToolbar({
  find,
  query,
  onQuery,
  filters,
  period,
  end,
  phone,
}: {
  /** The search field's placeholder and name. */
  find: string;
  query: string;
  onQuery: (query: string) => void;
  /** Leave it out when the page has no filter to show. */
  filters?: ReactNode;
  period?: string;
  end?: ReactNode;
  phone: boolean;
}) {
  const search = (
    <TextInput
      className={phone ? `${classes.search} ${classes.phone}` : classes.search}
      leftSection={<IconSearch size={16} />}
      placeholder={find}
      aria-label={find}
      data-list-search
      data-tour="list-find"
      value={query}
      onChange={(e) => onQuery(e.currentTarget.value)}
    />
  );
  if (phone)
    return (
      <>
        {search}
        {filters && <div className={classes.bar}>{filters}</div>}
      </>
    );
  return (
    <div className={classes.bar}>
      {search}
      {filters}
      {period && <span className={classes.period}>{period}</span>}
      {end}
    </div>
  );
}

/** A filter that shows how many rows it keeps, pressed while it is on. */
export function FilterChip({
  on,
  onToggle,
  label,
  count,
}: {
  on: boolean;
  onToggle: () => void;
  label: string;
  count: number;
}) {
  return (
    <UnstyledButton className={classes.chip} aria-pressed={on} onClick={onToggle}>
      {label}
      <em>{count}</em>
    </UnstyledButton>
  );
}

/** The card a search or filter with no match leaves. With a search on, it can clear it. */
export function NoMatch({ children, onClear }: { children: ReactNode; onClear?: () => void }) {
  const { t } = useTranslation();
  // The card goes away with the search, so the field takes the focus back.
  const clear = (e: React.MouseEvent<HTMLElement>) => {
    const field = e.currentTarget
      .closest("main")
      ?.querySelector<HTMLInputElement>("[data-list-search]");
    onClear?.();
    field?.focus();
  };
  return (
    <div className={classes.card}>
      <div className={classes.none}>
        <span>{children}</span>
        {onClear && (
          <Anchor
            component="button"
            type="button"
            className={classes.clear}
            fz="sm"
            fw={600}
            onClick={clear}
          >
            {t("common.clearSearch")}
          </Anchor>
        )}
      </div>
    </div>
  );
}
