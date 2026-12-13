import { ActionIcon, Button, Drawer, Select, Switch, Textarea } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import {
  IconAdjustmentsHorizontal,
  IconChartTreemap,
  IconFileText,
  IconGripVertical,
  IconTag,
  IconTarget,
  IconTrendingUp,
  IconWallet,
  type Icon,
} from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  closestCorners,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragOverEvent,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { type CSSProperties, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { User } from "../../../api/auth";
import {
  type Account,
  type Category,
  listAccounts,
  listCategories,
  savePreferences,
} from "../../../api/client";
import { notifyError } from "../../../notifyError";
import { useConfirm } from "../../confirmContext";
import classes from "./SectionsEditor.module.css";
import {
  ADDED_TYPES,
  type AddedType,
  BASE_SECTIONS,
  type DashboardSections,
  NOTE_MAX,
  type PlacedSection,
  REPEATABLE,
  type SectionRow,
  type SectionType,
  chosenId,
  keyOf,
  noteText,
  readSections,
} from "./sections";
import {
  addSection,
  dropEmptyRows,
  findSection,
  moveSection,
  removeSection,
  rowOf,
  setColumns,
  setConfig,
  setFiguresHidden,
  toggleHidden,
} from "./sectionsEdit";

const MONTHS = [6, 12, 24, 0];
const DEFAULT_ACCOUNT = "default";
const NEW_ROW = "row:new";

// dnd-kit ids: sections are "sec:<key>" (its id, or its type), rows "row:<index>",
// the drop zone "row:new".
const secId = (key: string) => `sec:${key}`;

/** The catalogue's tiles (#902), in the order of the P1 design. */
const TILE_ICONS: Record<AddedType, Icon> = {
  goals: IconTarget,
  networth: IconTrendingUp,
  spendingMap: IconChartTreemap,
  note: IconFileText,
  account: IconWallet,
  category: IconTag,
};
const rowId = (i: number) => `row:${i}`;

/** The drawer that edits the Personalizzata dashboard (#814); every change is saved as it is made. */
export function SectionsEditor(props: {
  opened: boolean;
  onClose: () => void;
  layout: DashboardSections;
  walletId: number;
  /** Open on this section's settings: an empty section's "Edit sections" (#902). */
  startKey?: string | null;
}) {
  const { t } = useTranslation();
  const narrow = useMediaQuery("(max-width: 47.99em)");
  return (
    <Drawer
      opened={props.opened}
      onClose={props.onClose}
      position="right"
      size={narrow ? "100%" : 360}
      title={t("dashboard.sections.edit")}
      padding={0}
      classNames={{
        header: classes.header,
        title: classes.title,
        body: classes.drawerBody,
        content: classes.content,
      }}
      data-testid="sections-editor"
    >
      {/* Mounted only while open, so it starts from the saved layout each time. */}
      <Editor {...props} />
    </Drawer>
  );
}

function Editor({
  layout: initial,
  walletId,
  onClose,
  startKey = null,
}: {
  layout: DashboardSections;
  walletId: number;
  onClose: () => void;
  startKey?: string | null;
}) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [layout, setLayout] = useState(initial);
  // The latest layout, for the drag handlers: several fire between two renders.
  const layoutRef = useRef(layout);
  const beforeDrag = useRef<DashboardSections | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(startKey);
  // The section just added from the catalogue, or the one the drawer opened
  // for: it takes the focus once, when it shows.
  const [addedKey, setAddedKey] = useState<string | null>(startKey);
  // The tile of a section just removed: the focus goes back to it.
  const [tileFocus, setTileFocus] = useState<AddedType | null>(null);
  // The names a One account or One category section goes by.
  const accountsQ = useQuery({
    queryKey: ["accounts", walletId],
    queryFn: () => listAccounts(walletId),
    enabled: walletId > 0,
  });
  const categoriesQ = useQuery({
    queryKey: ["categories", walletId],
    queryFn: () => listCategories(walletId),
    enabled: walletId > 0,
  });
  const names: Choices = { accounts: accountsQ.data ?? [], categories: categoriesQ.data ?? [] };

  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pending = useRef<DashboardSections | null>(null);
  const flush = () => {
    clearTimeout(timer.current);
    const next = pending.current;
    pending.current = null;
    if (next)
      savePreferences(qc, { dashboardSections: next }).catch((err: unknown) => {
        notifyError(err);
        // Back to what is saved, so the drawer and the page agree.
        if (!mounted.current) return;
        const saved = readSections(qc.getQueryData<User>(["me"])?.preferences?.dashboardSections);
        layoutRef.current = saved;
        setLayout(saved);
      });
  };
  const mounted = useRef(true);
  // Closing the drawer inside the debounce must not lose the last change.
  useEffect(
    () => () => {
      mounted.current = false;
      flush();
    },
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const apply = (next: DashboardSections, save = false) => {
    layoutRef.current = next;
    setLayout(next);
    if (save) {
      pending.current = next;
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, 400);
    }
  };
  const edit = (fn: (l: DashboardSections) => DashboardSections) =>
    apply(fn(layoutRef.current), true);

  const reset = async () => {
    const ok = await confirm({
      title: t("dashboard.sections.resetTitle"),
      body: t("dashboard.sections.resetBody"),
      confirmLabel: t("dashboard.sections.reset"),
      danger: true,
    });
    if (!ok) return;
    clearTimeout(timer.current);
    pending.current = null;
    apply(BASE_SECTIONS);
    savePreferences(qc, { dashboardSections: undefined }).catch(notifyError);
  };

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const keyFrom = (id: unknown): string | null =>
    String(id).startsWith("sec:") ? String(id).slice(4) : null;

  const onDragOver = (e: DragOverEvent) => {
    const key = keyFrom(e.active.id);
    if (!key || !e.over) return;
    const cur = layoutRef.current;
    const from = rowOf(cur, key);
    const overId = String(e.over.id);
    const overKey = keyFrom(overId);
    if (overId === NEW_ROW) {
      // Already alone in the last row: nothing to make.
      if (from === cur.rows.length - 1 && cur.rows[from].sections.length === 1) return;
      apply(moveSection(cur, key, { newRow: true }));
      return;
    }
    const to = overKey ? rowOf(cur, overKey) : Number(overId.slice(4));
    if (to < 0 || to === from) return;
    const index = overKey
      ? cur.rows[to].sections.findIndex((s) => keyOf(s) === overKey)
      : undefined;
    apply(moveSection(cur, key, { row: to }, index));
  };

  const onDragEnd = (e: DragEndEvent) => {
    setActiveKey(null);
    const key = keyFrom(e.active.id);
    if (!key || !e.over) {
      if (beforeDrag.current) apply(beforeDrag.current);
      return;
    }
    let next = layoutRef.current;
    const overKey = keyFrom(e.over.id);
    const row = rowOf(next, key);
    if (overKey && rowOf(next, overKey) === row) {
      const index = next.rows[row].sections.findIndex((s) => keyOf(s) === overKey);
      next = moveSection(next, key, { row }, index);
    }
    apply(dropEmptyRows(next), true);
  };

  const add = (type: AddedType) => {
    const { layout: next, key } = addSection(layoutRef.current, type);
    apply(next, true);
    // A section that needs a choice opens on it.
    if (REPEATABLE.includes(type) || type === "note") setOpenKey(key);
    setAddedKey(key);
  };

  // Removing a note that holds text asks first: the text goes with it.
  const remove = async (key: string) => {
    const s = findSection(layoutRef.current, key);
    if (!s) return;
    if (s.type === "note" && noteText(s.config).trim() !== "") {
      const ok = await confirm({
        title: t("dashboard.sections.removeNamed", { name: labelOf(key) }),
        body: t("dashboard.sections.removeNoteBody"),
        confirmLabel: t("dashboard.sections.remove"),
        danger: true,
      });
      if (!ok) return;
    }
    edit((l) => removeSection(l, key));
    setOpenKey(null);
    setTileFocus(s.type as AddedType);
  };

  // dnd-kit reads its own ids aloud by default ("sec:cashflow"): say names and rows instead.
  const labelIn = (from: DashboardSections, key: string) => {
    const s = findSection(from, key);
    return s ? sectionLabel(t, s, names).name : "";
  };
  const labelOf = (key: string) => labelIn(layoutRef.current, key);
  const nameOf = (id: unknown) => {
    const key = keyFrom(id);
    return key ? labelOf(key) : "";
  };
  const placeOf = (id: unknown, named = true) => {
    const over = String(id);
    if (over === NEW_ROW) return t("dashboard.sections.newRow");
    const overKey = keyFrom(over);
    const row = overKey ? rowOf(layoutRef.current, overKey) : Number(over.slice(4));
    const place = t("dashboard.sections.row", { n: row + 1 });
    return overKey && named ? `${labelOf(overKey)}, ${place}` : place;
  };
  const accessibility = {
    screenReaderInstructions: { draggable: t("dashboard.sections.a11y.instructions") },
    announcements: {
      onDragStart: ({ active }: { active: { id: unknown } }) =>
        t("dashboard.sections.a11y.picked", { name: nameOf(active.id) }),
      onDragOver: ({ active, over }: { active: { id: unknown }; over: { id: unknown } | null }) =>
        over
          ? t("dashboard.sections.a11y.over", { name: nameOf(active.id), place: placeOf(over.id) })
          : undefined,
      onDragEnd: ({ active, over }: { active: { id: unknown }; over: { id: unknown } | null }) =>
        over
          ? t("dashboard.sections.a11y.dropped", {
              name: nameOf(active.id),
              place: placeOf(over.id, false),
            })
          : t("dashboard.sections.a11y.cancelled", { name: nameOf(active.id) }),
      onDragCancel: ({ active }: { active: { id: unknown } }) =>
        t("dashboard.sections.a11y.cancelled", { name: nameOf(active.id) }),
    },
  };

  const onCancel = () => {
    setActiveKey(null);
    if (beforeDrag.current) apply(beforeDrag.current);
  };

  return (
    <div className={classes.root}>
      <p className={classes.sub}>{t("dashboard.sections.subtitle")}</p>
      <div className={classes.body}>
        <div className={classes.group}>
          <div className={classes.groupHead}>{t("dashboard.sections.top")}</div>
          <div className={classes.item} data-testid="sections-item-figures">
            <div className={classes.line}>
              <span className={classes.spacer} />
              <span className={classes.name}>
                {t("dashboard.sections.figures")}
                <span>{t("dashboard.sections.figuresSub")}</span>
              </span>
              <Switch
                checked={layout.figuresHidden !== true}
                onChange={(e) => edit((l) => setFiguresHidden(l, !e.currentTarget.checked))}
                aria-label={t("dashboard.sections.show", { name: t("dashboard.sections.figures") })}
              />
            </div>
          </div>
          <div className={classes.item} data-testid="sections-item-attention">
            <div className={classes.line}>
              <span className={classes.spacer} />
              <span className={classes.name}>
                {t("dashboard.sections.attention")}
                <span>{t("dashboard.sections.attentionSub")}</span>
              </span>
            </div>
          </div>
        </div>

        <DndContext
          sensors={sensors}
          accessibility={accessibility}
          collisionDetection={closestCorners}
          onDragStart={(e) => {
            beforeDrag.current = layoutRef.current;
            setActiveKey(keyFrom(e.active.id));
          }}
          onDragOver={onDragOver}
          onDragEnd={onDragEnd}
          onDragCancel={onCancel}
        >
          {layout.rows.map((row, i) => (
            <RowGroup
              key={i}
              index={i}
              columns={row.columns ?? shownColumns(row)}
              onColumns={(c) => edit((l) => setColumns(l, i, c))}
            >
              <SortableContext
                items={row.sections.map((s) => secId(keyOf(s)))}
                strategy={verticalListSortingStrategy}
              >
                {row.sections.map((s) => {
                  const key = keyOf(s);
                  return (
                    <SectionItem
                      key={key}
                      section={s}
                      choices={names}
                      walletId={walletId}
                      open={openKey === key}
                      focus={addedKey === key}
                      first={startKey === key}
                      onFocused={() => setAddedKey(null)}
                      onOpen={() => setOpenKey(openKey === key ? null : key)}
                      onToggle={() => edit((l) => toggleHidden(l, key))}
                      onConfig={(k, value) => edit((l) => setConfig(l, key, k, value))}
                      onRemove={() => void remove(key)}
                    />
                  );
                })}
              </SortableContext>
            </RowGroup>
          ))}
          <NewRowZone />
          <DragOverlay>
            {activeKey ? (
              <div className={`${classes.item} ${classes.overlay}`}>
                <div className={classes.line}>
                  <span className={classes.spacer} />
                  <span className={classes.name}>{labelIn(layout, activeKey)}</span>
                </div>
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
        <Catalogue
          layout={layout}
          onAdd={add}
          focusType={tileFocus}
          onFocused={() => setTileFocus(null)}
        />
      </div>
      <div className={classes.foot}>
        <Button variant="default" onClick={reset}>
          {t("dashboard.sections.reset")}
        </Button>
        <Button onClick={onClose}>{t("dashboard.sections.done")}</Button>
      </div>
    </div>
  );
}

type T = ReturnType<typeof useTranslation>["t"];

/** The wallet's accounts and categories, to name what a section is set to. */
interface Choices {
  accounts: Account[];
  categories: Category[];
}

function sectionName(t: T, type: SectionType): string {
  return (ADDED_TYPES as readonly string[]).includes(type) ||
    type === "spending" ||
    type === "budget"
    ? t(`dashboard.sections.names.${type}`)
    : t(`dashboard.base.${type}.title`);
}

/** A category as the pickers write it: "Food › Groceries". */
const categoryName = (c: Category, all: Category[]) => {
  const parent = c.parentId != null ? all.find((p) => p.id === c.parentId) : undefined;
  return parent ? `${parent.name} › ${c.name}` : c.name;
};

/**
 * A placed section's name and the line under it. One account and One category
 * go by what they are set to, so two of them read apart (and so do the
 * screen reader's words while one is moved).
 */
function sectionLabel(t: T, s: PlacedSection, choices: Choices): { name: string; sub: string } {
  if (s.type === "account") {
    const id = chosenId(s.config, "accountId");
    // A closed account is no choice: the page says it is gone, the picker leaves it out.
    const account = choices.accounts.find((a) => a.id === id && !a.closed);
    return account
      ? { name: account.name, sub: t("dashboard.sections.names.account") }
      : { name: t("dashboard.sections.names.account"), sub: t("dashboard.sections.chooseAccount") };
  }
  if (s.type === "category") {
    const id = chosenId(s.config, "categoryId");
    const category = choices.categories.find((c) => c.id === id);
    return category
      ? {
          name: categoryName(category, choices.categories),
          sub: t("dashboard.sections.names.category"),
        }
      : {
          name: t("dashboard.sections.names.category"),
          sub: t("dashboard.sections.chooseCategory"),
        };
  }
  if (s.type === "note") {
    const text = noteText(s.config).trim();
    return {
      name: sectionName(t, s.type),
      sub: text ? text.split("\n")[0] : t("dashboard.sections.sub.note"),
    };
  }
  if (s.type === "cashflow") {
    const months = typeof s.config?.months === "number" ? s.config.months : 12;
    return {
      name: sectionName(t, s.type),
      sub:
        months === 0
          ? t("dashboard.sections.monthsAllSub")
          : t("dashboard.sections.monthsCount", { count: months }),
    };
  }
  return { name: sectionName(t, s.type), sub: t(`dashboard.sections.sub.${s.type}`) };
}

/**
 * Add section (#902): a tile for each section the page can still take. One
 * account and One category are always there, as each copy has its own choice.
 */
function Catalogue({
  layout,
  onAdd,
  focusType,
  onFocused,
}: {
  layout: DashboardSections;
  onAdd: (type: AddedType) => void;
  /** A section of this type was just removed: its tile takes the focus. */
  focusType: AddedType | null;
  onFocused: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusType) return;
    ref.current
      ?.querySelector<HTMLButtonElement>(`[data-testid="sections-add-${focusType}"]`)
      ?.focus();
    onFocused();
  }, [focusType, onFocused]);
  const placed = new Set(layout.rows.flatMap((r) => r.sections.map((s) => s.type)));
  const types = ADDED_TYPES.filter((type) => REPEATABLE.includes(type) || !placed.has(type));
  return (
    <div ref={ref} className={classes.group} data-testid="sections-catalogue">
      <div className={classes.groupHead}>
        {t("dashboard.sections.add")}
        <span className={classes.perRow}>{t("dashboard.sections.addHint")}</span>
      </div>
      <div className={classes.tiles}>
        {types.map((type) => {
          const TileIcon = TILE_ICONS[type];
          return (
            <button
              key={type}
              type="button"
              className={classes.tile}
              onClick={() => onAdd(type)}
              data-testid={`sections-add-${type}`}
            >
              <TileIcon size={18} stroke={1.75} aria-hidden />
              <span>
                <b>{t(`dashboard.sections.names.${type}`)}</b>
                <span className={classes.tileSub}>{t(`dashboard.sections.sub.${type}`)}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// A row the user has not set shows as many columns as it has sections, at most three.
const shownColumns = (row: SectionRow) =>
  Math.min(3, Math.max(1, row.sections.filter((s) => !s.hidden).length)) as 1 | 2 | 3;

function RowGroup({
  index,
  columns,
  onColumns,
  children,
}: {
  index: number;
  columns?: 1 | 2 | 3;
  onColumns: (c: 1 | 2 | 3) => void;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const { setNodeRef } = useDroppable({ id: rowId(index) });
  return (
    <div className={classes.group}>
      {/* Only the head takes a drop: over the whole group, the keyboard's arrows
          could land on the row itself and leave the order as it was. */}
      <div className={classes.groupHead} ref={setNodeRef}>
        {t("dashboard.sections.row", { n: index + 1 })}
        <span className={classes.perRow}>{t("dashboard.sections.perRow")}</span>
        <div
          className={classes.seg}
          role="group"
          aria-label={t("dashboard.sections.rowColumns", { n: index + 1 })}
        >
          {([1, 2, 3] as const).map((c) => (
            <button key={c} type="button" aria-pressed={columns === c} onClick={() => onColumns(c)}>
              {c}
            </button>
          ))}
        </div>
      </div>
      {children}
    </div>
  );
}

function NewRowZone() {
  const { t } = useTranslation();
  const { setNodeRef, isOver } = useDroppable({ id: NEW_ROW });
  return (
    <div
      ref={setNodeRef}
      className={`${classes.newRow} ${isOver ? classes.newRowOver : ""}`}
      data-testid="sections-new-row"
    >
      {t("dashboard.sections.newRow")}
    </div>
  );
}

function SectionItem({
  section,
  choices,
  walletId,
  open,
  focus,
  first,
  onFocused,
  onOpen,
  onToggle,
  onConfig,
  onRemove,
}: {
  section: PlacedSection;
  choices: Choices;
  walletId: number;
  open: boolean;
  /** Just added: scrolled to, and its settings button takes the focus. */
  focus: boolean;
  /** The section the drawer opened for: the drawer's focus trap starts on it. */
  first: boolean;
  onFocused: () => void;
  onOpen: () => void;
  onToggle: () => void;
  onConfig: (key: string, value: unknown) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const key = keyOf(section);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: secId(key),
  });
  const { name, sub } = sectionLabel(t, section, choices);
  const added = (ADDED_TYPES as readonly string[]).includes(section.type);
  const hasSettings = added || section.type === "cashflow" || section.type === "forecast";
  const months = typeof section.config?.months === "number" ? section.config.months : 12;
  const settingsRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!focus) return;
    settingsRef.current?.scrollIntoView({ block: "nearest" });
    settingsRef.current?.focus({ preventScroll: true });
    // Once: a later move of the section must not pull the focus back.
    onFocused();
  }, [focus, onFocused]);
  const fieldId = useId();

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`${classes.item} ${open ? classes.itemOpen : ""} ${isDragging ? classes.dragging : ""}`}
      data-testid={`sections-item-${key}`}
    >
      <div className={classes.line}>
        <ActionIcon
          variant="subtle"
          color="gray"
          size={30}
          aria-label={t("dashboard.sections.move", { name })}
          className={classes.grip}
          {...attributes}
          {...listeners}
        >
          <IconGripVertical size={18} />
        </ActionIcon>
        <span className={classes.name}>
          {name}
          <span>{sub}</span>
        </span>
        {hasSettings && (
          <ActionIcon
            variant="subtle"
            color="gray"
            size={30}
            aria-label={t("dashboard.sections.settings", { name })}
            aria-expanded={open}
            onClick={onOpen}
            ref={settingsRef}
            // The drawer's first focus, when it opens for this section.
            data-autofocus={first || undefined}
          >
            <IconAdjustmentsHorizontal size={18} />
          </ActionIcon>
        )}
        <Switch
          checked={section.hidden !== true}
          onChange={onToggle}
          aria-label={t("dashboard.sections.show", { name })}
        />
      </div>
      {open && section.type === "cashflow" && (
        <div className={classes.settings}>
          <div className={classes.settingsRow}>
            <span id={fieldId}>{t("dashboard.sections.months")}</span>
            <Select
              aria-labelledby={fieldId}
              allowDeselect={false}
              data={MONTHS.map((m) => ({
                value: String(m),
                label:
                  m === 0
                    ? t("dashboard.sections.monthsAll")
                    : t("dashboard.sections.monthsCount", { count: m }),
              }))}
              value={String(months)}
              onChange={(v) => v != null && onConfig("months", Number(v))}
            />
          </div>
        </div>
      )}
      {open && section.type === "forecast" && (
        <ForecastSettings
          walletId={walletId}
          accountId={chosenId(section.config, "accountId")}
          onChange={(id) => onConfig("accountId", id)}
        />
      )}
      {open && added && (
        <div className={classes.settings}>
          {section.type === "account" && (
            <div className={classes.settingsRow}>
              <span id={fieldId}>{t("dashboard.sections.account")}</span>
              <Select
                aria-labelledby={fieldId}
                allowDeselect={false}
                placeholder={t("dashboard.sections.pickAccount")}
                data={choices.accounts
                  .filter((a) => !a.closed)
                  .map((a) => ({ value: String(a.id), label: a.name }))}
                value={String(chosenId(section.config, "accountId") ?? "") || null}
                onChange={(v) => v != null && onConfig("accountId", Number(v))}
              />
            </div>
          )}
          {section.type === "category" && (
            <div className={classes.settingsRow}>
              <span id={fieldId}>{t("dashboard.sections.category")}</span>
              <Select
                aria-labelledby={fieldId}
                allowDeselect={false}
                searchable
                placeholder={t("dashboard.sections.pickCategory")}
                data={choices.categories
                  .map((c) => ({ value: String(c.id), label: categoryName(c, choices.categories) }))
                  .sort((a, b) => a.label.localeCompare(b.label))}
                value={String(chosenId(section.config, "categoryId") ?? "") || null}
                onChange={(v) => v != null && onConfig("categoryId", Number(v))}
              />
            </div>
          )}
          {section.type === "note" && (
            <Textarea
              label={t("dashboard.sections.noteText")}
              autosize
              minRows={3}
              maxRows={10}
              maxLength={NOTE_MAX}
              value={noteText(section.config)}
              onChange={(e) => onConfig("text", e.currentTarget.value || undefined)}
              data-cb-sensitive
            />
          )}
          <div className={classes.settingsFoot}>
            <Button
              variant="subtle"
              color="red"
              size="compact-sm"
              className={classes.remove}
              // The app's destructive colour, in both schemes.
              style={{ "--button-color": "var(--cb-error)" } as CSSProperties}
              onClick={onRemove}
              aria-label={t("dashboard.sections.removeNamed", { name })}
            >
              {t("dashboard.sections.remove")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function ForecastSettings({
  walletId,
  accountId,
  onChange,
}: {
  walletId: number;
  accountId?: number;
  onChange: (id: number | undefined) => void;
}) {
  const { t } = useTranslation();
  const fieldId = useId();
  const accountsQ = useQuery({
    queryKey: ["accounts", walletId],
    queryFn: () => listAccounts(walletId),
    enabled: walletId > 0,
  });
  const data = [
    { value: DEFAULT_ACCOUNT, label: t("dashboard.sections.defaultAccount") },
    ...(accountsQ.data ?? [])
      .filter((a) => !a.closed)
      .map((a) => ({ value: String(a.id), label: a.name })),
  ];
  return (
    <div className={classes.settings}>
      <div className={classes.settingsRow}>
        <span id={fieldId}>{t("dashboard.sections.account")}</span>
        <Select
          aria-labelledby={fieldId}
          allowDeselect={false}
          data={data}
          value={
            accountId != null && data.some((d) => d.value === String(accountId))
              ? String(accountId)
              : DEFAULT_ACCOUNT
          }
          onChange={(v) => onChange(v == null || v === DEFAULT_ACCOUNT ? undefined : Number(v))}
        />
      </div>
    </div>
  );
}
