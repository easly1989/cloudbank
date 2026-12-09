import { ActionIcon, Button, Drawer, Select, Switch } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { IconAdjustmentsHorizontal, IconGripVertical } from "@tabler/icons-react";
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
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { User } from "../../../api/auth";
import { listAccounts, savePreferences } from "../../../api/client";
import { notifyError } from "../../../notifyError";
import { useConfirm } from "../../confirmContext";
import classes from "./SectionsEditor.module.css";
import {
  BASE_SECTIONS,
  type DashboardSections,
  type PlacedSection,
  type SectionRow,
  type SectionType,
  readSections,
} from "./sections";
import {
  dropEmptyRows,
  moveSection,
  rowOf,
  setColumns,
  setConfig,
  setFiguresHidden,
  toggleHidden,
} from "./sectionsEdit";

const MONTHS = [6, 12, 24, 0];
const DEFAULT_ACCOUNT = "default";
const NEW_ROW = "row:new";

// dnd-kit ids: sections are "sec:<type>", rows "row:<index>", the drop zone "row:new".
const secId = (type: SectionType) => `sec:${type}`;
const rowId = (i: number) => `row:${i}`;

/** The drawer that edits the Personalizzata dashboard (#814); every change is saved as it is made. */
export function SectionsEditor(props: {
  opened: boolean;
  onClose: () => void;
  layout: DashboardSections;
  walletId: number;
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
}: {
  layout: DashboardSections;
  walletId: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [layout, setLayout] = useState(initial);
  // The latest layout, for the drag handlers: several fire between two renders.
  const layoutRef = useRef(layout);
  const beforeDrag = useRef<DashboardSections | null>(null);
  const [activeType, setActiveType] = useState<SectionType | null>(null);
  const [openType, setOpenType] = useState<SectionType | null>(null);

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

  const typeOf = (id: unknown): SectionType | null =>
    String(id).startsWith("sec:") ? (String(id).slice(4) as SectionType) : null;

  const onDragOver = (e: DragOverEvent) => {
    const type = typeOf(e.active.id);
    if (!type || !e.over) return;
    const cur = layoutRef.current;
    const from = rowOf(cur, type);
    const overId = String(e.over.id);
    const overType = typeOf(overId);
    if (overId === NEW_ROW) {
      // Already alone in the last row: nothing to make.
      if (from === cur.rows.length - 1 && cur.rows[from].sections.length === 1) return;
      apply(moveSection(cur, type, { newRow: true }));
      return;
    }
    const to = overType ? rowOf(cur, overType) : Number(overId.slice(4));
    if (to < 0 || to === from) return;
    const index = overType
      ? cur.rows[to].sections.findIndex((s) => s.type === overType)
      : undefined;
    apply(moveSection(cur, type, { row: to }, index));
  };

  const onDragEnd = (e: DragEndEvent) => {
    setActiveType(null);
    const type = typeOf(e.active.id);
    if (!type || !e.over) {
      if (beforeDrag.current) apply(beforeDrag.current);
      return;
    }
    let next = layoutRef.current;
    const overType = typeOf(e.over.id);
    const row = rowOf(next, type);
    if (overType && rowOf(next, overType) === row) {
      const index = next.rows[row].sections.findIndex((s) => s.type === overType);
      next = moveSection(next, type, { row }, index);
    }
    apply(dropEmptyRows(next), true);
  };

  // dnd-kit reads its own ids aloud by default ("sec:cashflow"): say names and rows instead.
  const nameOf = (id: unknown) => {
    const type = typeOf(id);
    return type ? sectionName(t, type) : "";
  };
  const placeOf = (id: unknown, named = true) => {
    const over = String(id);
    if (over === NEW_ROW) return t("dashboard.sections.newRow");
    const overType = typeOf(over);
    const row = overType ? rowOf(layoutRef.current, overType) : Number(over.slice(4));
    const place = t("dashboard.sections.row", { n: row + 1 });
    return overType && named ? `${sectionName(t, overType)}, ${place}` : place;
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
    setActiveType(null);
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
            setActiveType(typeOf(e.active.id));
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
                items={row.sections.map((s) => secId(s.type))}
                strategy={verticalListSortingStrategy}
              >
                {row.sections.map((s) => (
                  <SectionItem
                    key={s.type}
                    section={s}
                    walletId={walletId}
                    open={openType === s.type}
                    onOpen={() => setOpenType(openType === s.type ? null : s.type)}
                    onToggle={() => edit((l) => toggleHidden(l, s.type))}
                    onConfig={(key, value) => edit((l) => setConfig(l, s.type, key, value))}
                  />
                ))}
              </SortableContext>
            </RowGroup>
          ))}
          <NewRowZone />
          <DragOverlay>
            {activeType ? (
              <div className={`${classes.item} ${classes.overlay}`}>
                <div className={classes.line}>
                  <span className={classes.spacer} />
                  <span className={classes.name}>{sectionName(t, activeType)}</span>
                </div>
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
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

function sectionName(t: T, type: SectionType): string {
  return type === "spending" || type === "budget"
    ? t(`dashboard.sections.names.${type}`)
    : t(`dashboard.base.${type}.title`);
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
  walletId,
  open,
  onOpen,
  onToggle,
  onConfig,
}: {
  section: PlacedSection;
  walletId: number;
  open: boolean;
  onOpen: () => void;
  onToggle: () => void;
  onConfig: (key: string, value: unknown) => void;
}) {
  const { t } = useTranslation();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: secId(section.type),
  });
  const name = sectionName(t, section.type);
  const hasSettings = section.type === "cashflow" || section.type === "forecast";
  const months = typeof section.config?.months === "number" ? section.config.months : 12;
  const sub =
    section.type === "cashflow"
      ? months === 0
        ? t("dashboard.sections.monthsAllSub")
        : t("dashboard.sections.monthsCount", { count: months })
      : t(`dashboard.sections.sub.${section.type}`);

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`${classes.item} ${open ? classes.itemOpen : ""} ${isDragging ? classes.dragging : ""}`}
      data-testid={`sections-item-${section.type}`}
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
            <span id="sections-months">{t("dashboard.sections.months")}</span>
            <Select
              aria-labelledby="sections-months"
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
          accountId={
            typeof section.config?.accountId === "number" ? section.config.accountId : undefined
          }
          onChange={(id) => onConfig("accountId", id)}
        />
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
        <span id="sections-account">{t("dashboard.sections.account")}</span>
        <Select
          aria-labelledby="sections-account"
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
