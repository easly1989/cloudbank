// The Base dashboard as data (#814): the sections in rows, under the figures
// and the things to look at. Base is one fixed description; Personalizzata
// (Base made to measure) will be the same description, changed by the user and
// saved, drawn by the same renderer.

export const SECTION_TYPES = [
  "cashflow",
  "forecast",
  "spending",
  "budget",
  "accounts",
  "upcoming",
  "latest",
] as const;
export type SectionType = (typeof SECTION_TYPES)[number];

export interface PlacedSection {
  type: SectionType;
  hidden?: boolean;
  /** Per-section settings, read by the section itself. */
  config?: Record<string, unknown>;
}

export interface SectionRow {
  sections: PlacedSection[];
}

export interface DashboardSections {
  rows: SectionRow[];
}

/**
 * How wide a section is beside the others in its row: the cash flow takes
 * twice the room of the 30-day forecast next to it, as in the design.
 */
export const SECTION_WEIGHT: Record<SectionType, number> = {
  cashflow: 2,
  forecast: 1,
  spending: 1,
  budget: 1,
  accounts: 1,
  upcoming: 1,
  latest: 1,
};

/** Base: the same for every user. */
export const BASE_SECTIONS: DashboardSections = {
  rows: [
    { sections: [{ type: "cashflow" }, { type: "forecast" }] },
    { sections: [{ type: "spending" }, { type: "budget" }] },
    { sections: [{ type: "accounts" }] },
    { sections: [{ type: "upcoming" }, { type: "latest" }] },
  ],
};

/** The CSS columns of a row: one track per shown section, by its weight. */
export function rowColumns(row: SectionRow): string {
  return row.sections
    .filter((s) => !s.hidden)
    .map((s) => `minmax(0, ${SECTION_WEIGHT[s.type]}fr)`)
    .join(" ");
}
