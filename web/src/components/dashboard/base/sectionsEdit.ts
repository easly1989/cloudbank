import {
  type DashboardSections,
  type PlacedSection,
  REPEATABLE,
  type SectionRow,
  type SectionType,
  keyOf,
  newSectionId,
} from "./sections";

/** Where a dragged section lands: an existing row (by index), or a new row at the end. */
export type DropTarget = { row: number } | { newRow: true };

/** The index of the row that holds a section (by its key: id or type), or -1. */
export function rowOf(layout: DashboardSections, key: string): number {
  return layout.rows.findIndex((r) => r.sections.some((s) => keyOf(s) === key));
}

/** The section with this key, if the layout has it. */
export function findSection(layout: DashboardSections, key: string): PlacedSection | undefined {
  for (const r of layout.rows) {
    const s = r.sections.find((x) => keyOf(x) === key);
    if (s) return s;
  }
  return undefined;
}

/**
 * Add a section from the catalogue (#902) in a new last row, from where it
 * moves like any other. A repeatable one gets an id of its own; the key of the
 * new section comes back with the layout.
 */
export function addSection(
  layout: DashboardSections,
  type: SectionType,
): { layout: DashboardSections; key: string } {
  const taken = new Set(layout.rows.flatMap((r) => r.sections.map(keyOf)));
  const placed: PlacedSection = REPEATABLE.includes(type)
    ? { id: newSectionId(type, taken), type }
    : { type };
  return {
    layout: { ...layout, rows: [...layout.rows, { sections: [placed] }] },
    key: keyOf(placed),
  };
}

/** Take a section off the page, and its row with it if it was alone there. */
export function removeSection(layout: DashboardSections, key: string): DashboardSections {
  return dropEmptyRows({
    ...layout,
    rows: layout.rows.map((r) => ({ ...r, sections: r.sections.filter((s) => keyOf(s) !== key) })),
  });
}

/**
 * Move a section to a row, before the section at `index` of that row (the end
 * when absent). Rows left empty stay, so the row numbers hold while a drag is
 * under way; `dropEmptyRows` clears them when it ends.
 */
export function moveSection(
  layout: DashboardSections,
  key: string,
  to: DropTarget,
  index?: number,
): DashboardSections {
  const from = rowOf(layout, key);
  if (from < 0) return layout;
  const moved = layout.rows[from].sections.find((s) => keyOf(s) === key)!;
  const rows: SectionRow[] = layout.rows.map((r) => ({
    ...r,
    sections: r.sections.filter((s) => keyOf(s) !== key),
  }));
  if ("newRow" in to) {
    rows.push({ sections: [moved] });
  } else {
    const list = rows[to.row].sections;
    list.splice(Math.min(index ?? list.length, list.length), 0, moved);
  }
  return { ...layout, rows };
}

/** The layout without its empty rows. */
export function dropEmptyRows(layout: DashboardSections): DashboardSections {
  return { ...layout, rows: layout.rows.filter((r) => r.sections.length > 0) };
}

/** How many sections a row shows side by side, in equal shares; Restore Base brings back its weights. */
export function setColumns(
  layout: DashboardSections,
  row: number,
  columns: 1 | 2 | 3,
): DashboardSections {
  return {
    ...layout,
    rows: layout.rows.map((r, i) => {
      if (i !== row) return r;
      return { ...r, columns } satisfies SectionRow;
    }),
  };
}

function mapSection(
  layout: DashboardSections,
  key: string,
  fn: (s: SectionRow["sections"][number]) => SectionRow["sections"][number],
): DashboardSections {
  return {
    ...layout,
    rows: layout.rows.map((r) => ({
      ...r,
      sections: r.sections.map((s) => (keyOf(s) === key ? fn(s) : s)),
    })),
  };
}

/** Show or hide a section. */
export function toggleHidden(layout: DashboardSections, key: string): DashboardSections {
  return mapSection(layout, key, (s) => {
    const { hidden, ...rest } = s;
    return hidden ? rest : { ...rest, hidden: true };
  });
}

/** Set one setting of a section; `undefined` removes it, and the last one removes the config. */
export function setConfig(
  layout: DashboardSections,
  section: string,
  key: string,
  value: unknown,
): DashboardSections {
  return mapSection(layout, section, (s) => {
    const { config, ...rest } = s;
    const next = { ...config };
    if (value === undefined) delete next[key];
    else next[key] = value;
    return Object.keys(next).length > 0 ? { ...rest, config: next } : rest;
  });
}

/** Show or hide the month's figures at the top. */
export function setFiguresHidden(layout: DashboardSections, hidden: boolean): DashboardSections {
  const next: DashboardSections = { ...layout, figuresHidden: true };
  if (!hidden) delete next.figuresHidden;
  return next;
}
