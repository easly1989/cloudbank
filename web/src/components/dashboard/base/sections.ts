// The Base dashboard as data (#814): the sections in rows, under the figures
// and the things to look at. Base is one fixed description; Personalizzata
// (Base made to measure) is the same description, changed by the user and
// saved in their preferences, drawn by the same renderer.

/** The sections of Base. */
export const BASE_TYPES = [
  "cashflow",
  "forecast",
  "spending",
  "budget",
  "accounts",
  "upcoming",
  "latest",
] as const;

/** The sections only Personalizzata has, added from the drawer's catalogue (#902). */
export const ADDED_TYPES = [
  "goals",
  "networth",
  "spendingMap",
  "note",
  "account",
  "category",
] as const;

export const SECTION_TYPES = [...BASE_TYPES, ...ADDED_TYPES] as const;
export type SectionType = (typeof SECTION_TYPES)[number];
export type AddedType = (typeof ADDED_TYPES)[number];

/** The sections that can be on the page more than once, each with its own choice. */
export const REPEATABLE: readonly SectionType[] = ["account", "category"];

export interface PlacedSection {
  /**
   * Set only on a section that can be there more than once ("account-2"); the
   * others are known by their type, so layouts saved before #902 read as they were.
   */
  id?: string;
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
  goals: 1,
  networth: 2,
  spendingMap: 1,
  note: 1,
  account: 1,
  category: 1,
};

/** The id a section's settings hold under `key` (an account, a category), if any. */
export const chosenId = (config: Record<string, unknown> | undefined, key: string) =>
  typeof config?.[key] === "number" ? (config[key] as number) : undefined;

/** The longest note the drawer takes. */
export const NOTE_MAX = 2000;

/** A Note section's text, as saved in its settings. */
export const noteText = (config?: Record<string, unknown>): string =>
  typeof config?.text === "string" ? config.text : "";

/** What tells a placed section from the others: its id, or its type. */
export const keyOf = (s: PlacedSection): string => s.id ?? s.type;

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

/** A free id for one more section of a repeatable type: "account-1", "account-2", … */
export function newSectionId(type: SectionType, taken: ReadonlySet<string>): string {
  let n = 1;
  while (taken.has(`${type}-${n}`)) n++;
  return `${type}-${n}`;
}

/**
 * The saved layout made safe to draw: unknown sections, repeats and empty rows
 * dropped, and any Base section missing from it put back, hidden, in a last row
 * (so a section added in a later version shows up in the editor). A repeatable
 * section keeps its id, or gets one when it has none or shares it; the others
 * are once each. Anything unreadable is Base.
 */
export function readSections(saved: unknown): DashboardSections {
  const rows = (saved as { rows?: unknown } | null)?.rows;
  if (!Array.isArray(rows)) return BASE_SECTIONS;
  const seen = new Set<string>();
  const ids = new Set<string>();
  // Repeatable sections with no usable id, given one once every saved id is known.
  const unnamed: PlacedSection[] = [];
  const out: SectionRow[] = [];
  for (const r of rows) {
    const list = (r as { sections?: unknown } | null)?.sections;
    if (!Array.isArray(list)) continue;
    const sections: PlacedSection[] = [];
    for (const raw of list) {
      const s = raw as Partial<PlacedSection> | null;
      if (!s || !isType(s.type)) continue;
      const repeatable = REPEATABLE.includes(s.type);
      if (!repeatable && seen.has(s.type)) continue;
      seen.add(s.type);
      const placed: PlacedSection = {
        type: s.type,
        ...(s.hidden === true ? { hidden: true } : {}),
        ...(s.config && typeof s.config === "object" ? { config: s.config } : {}),
      };
      if (repeatable) {
        const id = s.id;
        if (typeof id === "string" && id.startsWith(`${s.type}-`) && !ids.has(id)) {
          ids.add(id);
          placed.id = id;
        } else unnamed.push(placed);
      }
      sections.push(placed);
    }
    if (sections.length === 0) continue;
    const columns = (r as SectionRow).columns;
    out.push({ ...(columns === 1 || columns === 2 || columns === 3 ? { columns } : {}), sections });
  }
  for (const s of unnamed) {
    s.id = newSectionId(s.type, ids);
    ids.add(s.id);
  }
  const missing = BASE_TYPES.filter((t) => !seen.has(t));
  if (missing.length > 0) out.push({ sections: missing.map((type) => ({ type, hidden: true })) });
  return {
    ...((saved as DashboardSections).figuresHidden === true ? { figuresHidden: true } : {}),
    rows: out,
  };
}
