import {
  Group,
  Select,
  Text,
  defaultOptionsFilter,
  type ComboboxItem,
  type OptionsFilter,
  type SelectProps,
} from "@mantine/core";
import { IconPlus } from "@tabler/icons-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { sameName } from "../sameName";

const CREATE = "__create__";

/** `name` is what an option is called when its label says more, as a subcategory's does. */
type Option = ComboboxItem & { name?: string };

const startsWith = (o: Option, typed: string) =>
  (o.name ?? o.label).trim().toLowerCase().startsWith(typed.toLowerCase());

// CreatableSelect is a searchable Select that offers to create what was typed
// when it matches nothing (#531): "+ Create «Coffee»" as the last option. It is
// not offered for a name that already exists, whatever its case — that one is
// in the list already, and picking it is the answer. While the list is still
// loading the field says so, and offers to create nothing: it cannot tell yet
// whether the name exists (#876).
//
// With `pickTop`, typing highlights the top match, names that start with the
// text first. Enter picks what is highlighted. Tab picks it on the way out, but
// a top match only when its name starts with the text, so that nobody takes a
// wrong name by accident. The create option is never highlighted by itself, and
// Tab never picks it (#1045).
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
  const isNew =
    !loading &&
    typed !== "" &&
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
    data.some((o) => o.label.toLowerCase().includes(typed.toLowerCase()));
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one render is the point, see above
    if (highlight) setWanted(false);
  }, [highlight]);

  // The arrows moved the highlight in the open list, so it was chosen.
  const moved = useRef(false);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    props.onKeyDown?.(e);
    const open = e.currentTarget.getAttribute("aria-expanded") === "true";
    if (e.key === "ArrowDown" || e.key === "ArrowUp") moved.current = open;
    if (!pickTop || !open || e.key !== "Tab") return;
    if (e.ctrlKey || e.altKey || e.metaKey || e.nativeEvent.isComposing) return;
    const marked = document
      .getElementById(e.currentTarget.getAttribute("aria-controls") ?? "")
      ?.querySelector<HTMLElement>("[data-combobox-selected]");
    const option = data.find((o) => o.value === marked?.getAttribute("value"));
    if (option && (moved.current || (searching && startsWith(option, typed)))) marked?.click();
  };

  // The create option stays whatever the filter thinks of its label.
  const filter: OptionsFilter = (input) => {
    const rest = input.options.filter((o) => !("value" in o && o.value === CREATE));
    const found = defaultOptionsFilter({ ...input, options: rest }) as ComboboxItem[];
    if (pickTop && searching) {
      const first = new Set(data.filter((o) => startsWith(o, typed)).map((o) => o.value));
      found.sort((a, b) => Number(first.has(b.value)) - Number(first.has(a.value)));
    }
    return isNew ? [...found, { value: CREATE, label: createLabel(typed) }] : found;
  };

  return (
    <Select
      // Picking the selected one again keeps it: clearing is the × button's.
      allowDeselect={false}
      {...props}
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
