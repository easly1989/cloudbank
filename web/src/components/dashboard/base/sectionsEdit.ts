import type { DashboardSections, SectionRow, SectionType } from "./sections";

/** Where a dragged section lands: an existing row (by index), or a new row at the end. */
export type DropTarget = { row: number } | { newRow: true };

/** The index of the row that holds a section, or -1. */
export function rowOf(layout: DashboardSections, type: SectionType): number {
  return layout.rows.findIndex((r) => r.sections.some((s) => s.type === type));
}

/**
 * Move a section to a row, before the section at `index` of that row (the end
 * when absent). Rows left empty stay, so the row numbers hold while a drag is
 * under way; `dropEmptyRows` clears them when it ends.
 */
export function moveSection(
  layout: DashboardSections,
  type: SectionType,
  to: DropTarget,
  index?: number,
): DashboardSections {
  const from = rowOf(layout, type);
  if (from < 0) return layout;
  const moved = layout.rows[from].sections.find((s) => s.type === type)!;
  const rows: SectionRow[] = layout.rows.map((r) => ({
    ...r,
    sections: r.sections.filter((s) => s.type !== type),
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

/** How many sections a row shows side by side; the one already set clears it, back to the Base weights. */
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
  type: SectionType,
  fn: (s: SectionRow["sections"][number]) => SectionRow["sections"][number],
): DashboardSections {
  return {
    ...layout,
    rows: layout.rows.map((r) => ({
      ...r,
      sections: r.sections.map((s) => (s.type === type ? fn(s) : s)),
    })),
  };
}

/** Show or hide a section. */
export function toggleHidden(layout: DashboardSections, type: SectionType): DashboardSections {
  return mapSection(layout, type, (s) => {
    const { hidden, ...rest } = s;
    return hidden ? rest : { ...rest, hidden: true };
  });
}

/** Set one setting of a section; `undefined` removes it, and the last one removes the config. */
export function setConfig(
  layout: DashboardSections,
  type: SectionType,
  key: string,
  value: unknown,
): DashboardSections {
  return mapSection(layout, type, (s) => {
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
