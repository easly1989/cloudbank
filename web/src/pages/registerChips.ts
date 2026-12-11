import type { FilterChip } from "../components/FilterChips";
import { activeFilters, type Filters } from "./registerFilterModel";

/**
 * What a phone's chips say of the filters that hold an id or an amount (#921):
 * the payee, category or status by name, the amounts formatted.
 */
export interface ChipValues {
  payee: (id: number) => string | undefined;
  category: (id: number) => string | undefined;
  status: (status: number) => string;
  amount: (minor: number) => string;
}

/**
 * The register's active filters as chips, each clearing only itself. With
 * `values`, as on a phone, a chip says what it keeps rather than only which
 * filter it is: "Groceries", "Minimum amount -100.00 €".
 */
export function registerChips(
  filters: Filters,
  onFilters: (f: Filters) => void,
  t: (key: string) => string,
  values?: ChipValues,
): FilterChip[] {
  const named = (id: string): string | undefined => {
    if (!values) return undefined;
    const f = filters;
    if (id === "payee" && f.payeeId !== null) return values.payee(f.payeeId);
    if (id === "category" && f.categoryId !== null) return values.category(f.categoryId);
    if (id === "status" && f.status !== null) return values.status(f.status);
    if (id === "amountMin" && f.amountMin !== null)
      return `${t("filters.chip.amountMin")} ${values.amount(f.amountMin)}`;
    if (id === "amountMax" && f.amountMax !== null)
      return `${t("filters.chip.amountMax")} ${values.amount(f.amountMax)}`;
    return undefined;
  };
  return activeFilters(filters).map((c) => ({
    id: c.id,
    label: named(c.id) ?? (c.value ? `${t(c.labelKey)}: ${c.value}` : t(c.labelKey)),
    onRemove: () => onFilters(c.clear(filters)),
  }));
}

// Clearing every chip at once, by asking each one to clear itself — so "clear
// all" can never drift from what the individual chips do.
export function clearedFacets(f: Filters): Filters {
  return activeFilters(f).reduce((acc, c) => c.clear(acc), f);
}
