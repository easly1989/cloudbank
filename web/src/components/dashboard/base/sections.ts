// The Base dashboard as data (#814): the sections in rows, under the figures
// and the things to look at. Base is one fixed description; Personalizzata
// (Base made to measure) is the same description, changed by the user and
// saved in their preferences, drawn by the same renderer.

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
  /** Sections side by side; absent, each takes its weight, as in Base. */
  columns?: 1 | 2 | 3;
  sections: PlacedSection[];
}

export interface DashboardSections {
  /** The month's figures at the top. The things to look at cannot be hidden. */
  figuresHidden?: boolean;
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

/** The CSS columns of a row: the count the user chose, or one track per shown section, by its weight. */
export function rowColumns(row: SectionRow): string {
  if (row.columns) return `repeat(${row.columns}, minmax(0, 1fr))`;
  return row.sections
    .filter((s) => !s.hidden)
    .map((s) => `minmax(0, ${SECTION_WEIGHT[s.type]}fr)`)
    .join(" ");
}

const isType = (v: unknown): v is SectionType => SECTION_TYPES.includes(v as SectionType);

/**
 * The saved layout made safe to draw: unknown sections, repeats and empty rows
 * dropped, and any Base section missing from it put back, hidden, in a last row
 * (so a section added in a later version shows up in the editor). Anything
 * unreadable is Base.
 */
export function readSections(saved: unknown): DashboardSections {
  const rows = (saved as { rows?: unknown } | null)?.rows;
  if (!Array.isArray(rows)) return BASE_SECTIONS;
  const seen = new Set<SectionType>();
  const out: SectionRow[] = [];
  for (const r of rows) {
    const list = (r as { sections?: unknown } | null)?.sections;
    if (!Array.isArray(list)) continue;
    const sections: PlacedSection[] = [];
    for (const raw of list) {
      const s = raw as Partial<PlacedSection> | null;
      if (!s || !isType(s.type) || seen.has(s.type)) continue;
      seen.add(s.type);
      sections.push({
        type: s.type,
        ...(s.hidden === true ? { hidden: true } : {}),
        ...(s.config && typeof s.config === "object" ? { config: s.config } : {}),
      });
    }
    if (sections.length === 0) continue;
    const columns = (r as SectionRow).columns;
    out.push({ ...(columns === 1 || columns === 2 || columns === 3 ? { columns } : {}), sections });
  }
  const missing = SECTION_TYPES.filter((t) => !seen.has(t));
  if (missing.length > 0) out.push({ sections: missing.map((type) => ({ type, hidden: true })) });
  return {
    ...((saved as DashboardSections).figuresHidden === true ? { figuresHidden: true } : {}),
    rows: out,
  };
}
