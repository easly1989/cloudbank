import {
  Group,
  Select,
  Text,
  defaultOptionsFilter,
  type ComboboxItem,
  type OptionsFilter,
  type SelectProps,
} from "@mantine/core";
import { useMergedRef } from "@mantine/hooks";
import { IconPlus } from "@tabler/icons-react";
import { useEffect, useReducer, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { sameName } from "../sameName";

const CREATE = "__create__";

/**
 * `name` is what an option is called when its label says more, as a
 * subcategory's does; `parent` is then the name of the category it is in.
 */
type Option = ComboboxItem & { name?: string; parent?: string };

const nameStarts = (name: string, typed: string) =>
  name.trim().toLowerCase().startsWith(typed.toLowerCase());

const nameOf = (o: Option) => o.name ?? o.label;

const startsWith = (o: Option, typed: string) => nameStarts(nameOf(o), typed);

/**
 * How many of the two names are only begun when the text is a subcategory's
 * path, "parent > child" or "parent:child", or null when it is not. A name may
 * have such a sign in it, so each one is tried as the separator.
 */
const pathRank = ({ name, parent }: Option, typed: string) => {
  if (name === undefined || parent === undefined) return null;
  const ranks = [...typed.matchAll(/[>:›]/g)].flatMap(({ index }) => {
    const [up, own] = [typed.slice(0, index).trim(), typed.slice(index + 1).trim()];
    if (up === "" || !nameStarts(parent, up) || !nameStarts(name, own)) return [];
    return [Number(!sameName(parent, up)) + Number(!sameName(name, own))];
  });
  return ranks.length > 0 ? Math.min(...ranks) : null;
};

/** The lower, the closer: the exact name, a subcategory's own or path, a start, the rest. */
const rank = (o: Option, typed: string) => {
  if (sameName(o.label, typed)) return 0;
  if (o.name !== undefined && sameName(o.name, typed)) return 1;
  if (startsWith(o, typed)) return 2;
  return 1 + (pathRank(o, typed) ?? 3);
};

const highlightedIn = (input: HTMLInputElement) =>
  document
    .getElementById(input.getAttribute("aria-controls") ?? "")
    ?.querySelector<HTMLElement>("[data-combobox-selected]");

// CreatableSelect is a searchable Select that offers to create what was typed
// when it matches nothing (#531): "+ Create «Coffee»" as the last option. It is
// not offered for a name that already exists, whatever its case — that one is
// in the list already, and picking it is the answer. While the list is still
// loading the field says so, and offers to create nothing: it cannot tell yet
// whether the name exists (#876).
//
// With `pickTop`, typing highlights the top match: the exact name first (a main
// category before a subcategory), then names that start with the text. Enter
// picks what is highlighted. Tab picks it on the way out, but a top match only
// when its name starts with the text, so that nobody takes a wrong name by
// accident. When another match as good has the same name, as a subcategory of
// another parent can, Tab picks neither and stays in the open list. The create
// option is never highlighted by itself, and Tab never picks it (#1045). A
// subcategory is also found by its path, "parent > child" or "parent:child", each
// by the start of its name; Tab needs some of the child's.
export function CreatableSelect({
  names,
  createLabel,
  onCreate,
  onChange,
  data,
  loading = false,
  pickTop = false,
  ...props
}: Omit<SelectProps, "data" | "onChange" | "searchable" | "searchValue" | "onSearchChange"> & {
  data: Option[];
  /** Every existing name, to tell whether the typed one is new. */
  names: string[];
  createLabel: (name: string) => string;
  /** Creates the entry and resolves to the value to select, if any. */
  onCreate: (name: string) => Promise<string | null>;
  onChange: (value: string | null) => void;
  /** The list has not arrived yet. */
  loading?: boolean;
  /** Highlight the top match while typing, for Enter and Tab to pick. */
  pickTop?: boolean;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const typed = search.trim();
  const byPath = (o: Option) => pickTop && pathRank(o, typed) !== null;
  const isNew =
    !loading &&
    typed !== "" &&
    !data.some(byPath) &&
    !names.some((n) => sameName(n, typed)) &&
    !data.some((o) => sameName(o.label, typed));
  const options = isNew ? [...data, { value: CREATE, label: createLabel(typed) }] : data;

  // The picked one's name in the field is not a search: the whole list shows.
  const searching = typed !== "" && search !== data.find((o) => o.value === props.value)?.label;
  // Each change of the text asks for one highlight, given as soon as something
  // matches. It is on for one render only: left on, Mantine would also mark an
  // option of the old list on the next key, and Enter could then pick "create".
  const [wanted, setWanted] = useState(false);
  const highlight =
    pickTop &&
    wanted &&
    searching &&
    data.some((o) => o.label.toLowerCase().includes(typed.toLowerCase()) || byPath(o));
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one render is the point, see above
    if (highlight) setWanted(false);
  }, [highlight]);

  // Mantine tells a screen reader about the highlight only when the arrows move
  // it, and takes no value from here. So it is written on the field after every
  // render, by when Mantine has highlighted; what else moves it asks for one.
  const field = useRef<HTMLInputElement>(null);
  const ref = useMergedRef(field, props.ref);
  const [, announce] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!pickTop || !field.current) return;
    const id = highlightedIn(field.current)?.id;
    if (id) field.current.setAttribute("aria-activedescendant", id);
    else field.current.removeAttribute("aria-activedescendant");
  });

  // The arrows moved the highlight in the open list, so it was chosen.
  const moved = useRef(false);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    props.onKeyDown?.(e);
    const open = e.currentTarget.getAttribute("aria-expanded") === "true";
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      moved.current = open;
      announce();
    }
    if (!pickTop || !open || e.key !== "Tab") return;
    if (e.ctrlKey || e.altKey || e.metaKey || e.nativeEvent.isComposing) return;
    const marked = highlightedIn(e.currentTarget);
    const option = data.find((o) => o.value === marked?.getAttribute("value"));
    if (!option) return;
    if (!moved.current) {
      const named = startsWith(option, typed) || (byPath(option) && !/[>:›]$/.test(typed));
      if (!searching || !named) return;
      const shared = data.some(
        (o) =>
          o.value !== option.value &&
          rank(o, typed) === rank(option, typed) &&
          sameName(nameOf(o), nameOf(option)),
      );
      if (shared) return e.preventDefault();
    }
    marked?.click();
  };

  // The create option stays whatever the filter thinks of its label.
  const filter: OptionsFilter = (input) => {
    const rest = input.options.filter((o) => !("value" in o && o.value === CREATE));
    const found = defaultOptionsFilter({ ...input, options: rest }) as ComboboxItem[];
    if (pickTop && searching) {
      const paths = new Set(data.filter(byPath).map((o) => o.value));
      for (const o of found) paths.delete(o.value);
      found.push(...(rest as ComboboxItem[]).filter((o) => paths.has(o.value)));
      const ranks = new Map(data.map((o) => [o.value, rank(o, typed)]));
      found.sort((a, b) => ranks.get(a.value)! - ranks.get(b.value)!);
    }
    return isNew ? [...found, { value: CREATE, label: createLabel(typed) }] : found;
  };

  return (
    <Select
      // Picking the selected one again keeps it: clearing is the × button's.
      allowDeselect={false}
      {...props}
      ref={ref}
      onDropdownOpen={() => {
        props.onDropdownOpen?.();
        announce();
      }}
      onDropdownClose={() => {
        props.onDropdownClose?.();
        announce();
      }}
      nothingFoundMessage={loading ? t("transactions.listLoading") : props.nothingFoundMessage}
      data={options}
      searchable
      searchValue={search}
      onSearchChange={(text) => {
        setSearch(text);
        setWanted(true);
        moved.current = false;
      }}
      selectFirstOptionOnChange={highlight}
      onKeyDown={onKeyDown}
      filter={filter}
      renderOption={({ option }) =>
        option.value === CREATE ? (
          <Group gap={8} wrap="nowrap" c="var(--mantine-primary-color-filled)">
            <IconPlus size={16} style={{ flexShrink: 0 }} />
            <Text inherit fw={500}>
              {option.label}
            </Text>
          </Group>
        ) : (
          option.label
        )
      }
      onChange={(v) => {
        if (v !== CREATE) onChange(v);
      }}
      onOptionSubmit={(v) => {
        if (v !== CREATE || creating) return;
        setCreating(true);
        void onCreate(typed)
          .then((value) => {
            if (value != null) onChange(value);
          })
          .finally(() => setCreating(false));
      }}
    />
  );
}
