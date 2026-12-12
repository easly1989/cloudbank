import { Anchor, TextInput, UnstyledButton } from "@mantine/core";
import { IconSearch } from "@tabler/icons-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

import classes from "./listFrame.module.css";

/**
 * The toolbar row of the list pages (#817, C1): the search, the page's
 * filters, and on the right the note on what the figures cover and anything
 * the page adds after it (Categories' Rows / Index). It wraps when narrow.
 *
 * A phone (#925, the #824 mockup) has the note and a line saying what the
 * bar's Filters hold in force (`on`); its filters are in that sheet, not
 * here. The search is the bar's Find: the field is out of sight until Find
 * focuses it (findInList), then stays, across the width.
 */
export function ListToolbar({
  find,
  query,
  onQuery,
  filters,
  period,
  end,
  on,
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
  /** On a phone, the filters and the order in force, in a line. */
  on?: string;
  phone: boolean;
}) {
  // Once found, the field stays: hiding it again would move the list under a
  // finger already on its way to a row.
  const [shown, setShown] = useState(false);
  const search = (
    <TextInput
      className={phone ? `${classes.search} ${classes.phone}` : classes.search}
      wrapperProps={{ "data-shown": phone && !shown && !query ? "no" : undefined }}
      leftSection={<IconSearch size={16} />}
      placeholder={find}
      aria-label={find}
      data-list-search
      data-tour={phone ? undefined : "list-find"}
      value={query}
      onFocus={() => setShown(true)}
      onChange={(e) => onQuery(e.currentTarget.value)}
    />
  );
  // Nothing to say above it (Rules): the field alone, no empty block.
  if (phone && !period && !on) return search;
  if (phone)
    return (
      <div className={classes.phoneHead}>
        {period && <p className={classes.hint}>{period}</p>}
        {on && <p className={classes.hint}>{on}</p>}
        {search}
      </div>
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
