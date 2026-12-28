import { Checkbox, UnstyledButton, VisuallyHidden } from "@mantine/core";
import { useLongPress } from "@mantine/hooks";
import {
  IconArrowsExchange,
  IconBan,
  IconBell,
  IconCircleCheck,
  IconClock,
  IconLock,
  IconMail,
  IconPaperclip,
} from "@tabler/icons-react";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Account, ReconciledMark, RegisterRow } from "../api/client";
import { amountColor, negativeOnlyColor } from "../amountTone";
import { useDateFormat } from "../dates";
import { formatMinor, type MoneyFormat } from "../money";
import { useToday } from "../useToday";
import classes from "./RegisterPhone.module.css";
import { dayTitle, startsDay } from "./registerDays";
import type { PagedLedger } from "./registerPaging";
import { RegisterRowMenu, type RowMenuAt } from "./RegisterRowMenu";

// The register on a phone (#921, variant AB of the #824 mockup): each row a
// card of two lines under a header per day, with nothing to scroll sideways.
// Payee and amount on the first line; the date, the category and as much memo
// as two lines hold on the second, the running balance small on the right.
//
// The list scrolls with the page, as the mockup's screen does, and is
// virtualised against the window: the ledger comes in pages (#845) and the
// rows on screen ask for theirs, as the desktop's ledger does. A tap opens the
// row; a long press (or a right click) opens its menu; while rows are being
// picked (Select rows, or the reconcile) a tap picks it instead.

const STATUS_MARK: Partial<Record<number, typeof IconLock>> = {
  1: IconCircleCheck,
  2: IconLock,
  3: IconBell,
  4: IconBan,
};
// A card of two lines, before it is measured.
const ESTIMATE = 62;

export interface RegisterPhoneListProps {
  rows: RegisterRow[];
  paged: PagedLedger;
  accounts: Account[];
  fmt: MoneyFormat;
  /** In the ledger's own order (by date): rows are grouped by day. */
  grouped: boolean;
  /** The block above the list, whose height moves where the list starts. */
  aboveRef: React.RefObject<HTMLDivElement | null>;
  /** Rows are being picked: a tap picks rather than opens. */
  selecting: boolean;
  selected: Set<number>;
  onToggleSelect: (id: number) => void;
  onEdit: (row: RegisterRow) => void;
  onDuplicate: (row: RegisterRow) => void;
  onOtherSide?: (row: RegisterRow) => void;
  onDelete: (row: RegisterRow) => void;
  onToggleStatus: (row: RegisterRow, status: number) => void;
  onSaveTemplate: (row: RegisterRow) => void;
  onMove: (row: RegisterRow) => void;
  onBulkMerge?: () => void;
  onBulkMove?: () => void;
  onBulkEdit?: () => void;
  onBulkDelete?: () => void;
  /** The Columns panel's choices that a card can follow. */
  showCategory: boolean;
  showBalance: boolean;
  /** The band saying what the filter keeps out of sight. */
  notice?: ReactNode;
  arrivedId?: number | null;
  landOnId?: number | null;
}

export function RegisterPhoneList({
  rows,
  paged,
  accounts,
  fmt,
  grouped,
  aboveRef,
  selecting,
  selected,
  onToggleSelect,
  onEdit,
  onDuplicate,
  onOtherSide,
  onDelete,
  onToggleStatus,
  onSaveTemplate,
  onMove,
  onBulkMerge,
  onBulkMove,
  onBulkEdit,
  onBulkDelete,
  showCategory,
  showBalance,
  notice,
  arrivedId,
  landOnId,
}: RegisterPhoneListProps) {
  const { t, i18n } = useTranslation();
  const fmtDate = useDateFormat();
  const today = useToday();
  const listRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<RowMenuAt | null>(null);

  // Where the rows start on the page, under any notice: the virtualiser
  // counts from there.
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const measure = () => setMargin(Math.round(el.getBoundingClientRect().top + window.scrollY));
    measure();
    const ro = new ResizeObserver(measure);
    if (aboveRef.current) ro.observe(aboveRef.current);
    ro.observe(el.parentElement ?? el);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [aboveRef]);

  const rowAt = (index: number) => rows[paged.at.get(index) ?? -1];
  const virtualizer = useWindowVirtualizer({
    count: paged.total,
    estimateSize: () => ESTIMATE,
    overscan: 8,
    scrollMargin: margin,
    getItemKey: (index) => rowAt(index)?.id ?? `loading-${index}`,
  });
  const items = virtualizer.getVirtualItems();

  // The rows on screen, so the pages under them are asked for.
  const onRange = paged.onRange;
  const first = virtualizer.range?.startIndex ?? items[0]?.index ?? 0;
  const last = virtualizer.range?.endIndex ?? items.at(-1)?.index ?? 0;
  useEffect(() => {
    onRange(first, last);
  }, [onRange, first, last]);

  // Another account, filter or sort is another ledger: it starts at its top.
  const key = paged.key;
  const marginRef = useRef(margin);
  useEffect(() => {
    marginRef.current = margin;
  }, [margin]);
  useEffect(() => {
    if (window.scrollY > marginRef.current) window.scrollTo({ top: 0 });
  }, [key]);

  // A row the reader came here for (?txn=, #546): brought to the middle and
  // marked; one not loaded is found by the server (#847).
  const [landed, setLanded] = useState<number | null>(null);
  // Let go of: the same row can be arrived at again.
  if (landOnId == null && landed != null) setLanded(null);
  const askedFor = useRef("");
  const recentred = useRef<number | null>(null);
  useEffect(() => {
    if (landOnId == null) {
      askedFor.current = "";
      recentred.current = null;
    }
    if (landOnId == null || landed === landOnId) return;
    const land = (at: number) => {
      setLanded(landOnId);
      virtualizer.scrollToIndex(at, { align: "center" });
    };
    const i = rows.findIndex((r) => r.id === landOnId);
    if (i >= 0) {
      // A question still out for an earlier link no longer lands.
      askedFor.current = "";
      return land(paged.index[i]);
    }
    const ask = `${landOnId}|${paged.key}`;
    if (!paged.answered || askedFor.current === ask) return;
    askedFor.current = ask;
    void paged.positionOf(landOnId).then((at) => {
      if (at != null && askedFor.current === ask) land(at);
    });
  }, [landOnId, landed, rows, paged, virtualizer]);

  // The first scroll goes by estimated heights. Once the row has arrived and
  // it and its neighbours are drawn and measured, centre it again, once.
  const landedAt = landed == null ? -1 : rows.findIndex((r) => r.id === landed);
  const landedIndex = landedAt >= 0 ? paged.index[landedAt] : null;
  useEffect(() => {
    if (landed == null || landedIndex == null || recentred.current === landed) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        recentred.current = landed;
        virtualizer.scrollToIndex(landedIndex, { align: "center" });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [landed, landedIndex, virtualizer]);

  const accountName = (id?: number | null) => accounts.find((a) => a.id === id)?.name;
  const title = (iso: string) => dayTitle(iso, today, i18n.language, fmtDate, t);
  const starts = (index: number) => startsDay(index, paged.at, rows, grouped);

  const markLine = (m: ReconciledMark) => (
    <div className={classes.mark}>
      <span>{m.from === m.to ? fmtDate(m.to) : `${fmtDate(m.from)} – ${fmtDate(m.to)}`}</span>
      <i />
      <span>
        {m.closesLedger
          ? t("register.reconciledAll")
          : t("register.reconciledRun", { count: m.count })}
      </span>
    </div>
  );
  const markAfter = paged.marks.get(paged.total) ?? null;

  return (
    <div className={classes.list} aria-label={t("register.ledger")} role="region">
      {notice}
      {grouped && <HeldDay title={title} />}
      <div ref={listRef} style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
        {items.map((vi) => {
          const r = rowAt(vi.index);
          const above = paged.marks.get(vi.index);
          const after = markAfter && vi.index === paged.total - 1 ? markAfter : null;
          return (
            <div
              key={vi.key}
              data-index={vi.index}
              data-day={r?.date}
              ref={virtualizer.measureElement}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                transform: `translateY(${vi.start - margin}px)`,
              }}
            >
              {above && markLine(above)}
              {r ? (
                <>
                  {starts(vi.index) && (
                    <div className={classes.dayHead} role="heading" aria-level={2} data-day-head>
                      <span>{title(r.date)}</span>
                    </div>
                  )}
                  <PhoneRow
                    row={r}
                    who={
                      r.transferId != null
                        ? (accountName(r.transferAccountId) ?? t("transfers.transfer"))
                        : r.payeeName
                    }
                    fmt={fmt}
                    future={r.date > today}
                    ends={
                      !grouped || starts(vi.index + 1) || vi.index === paged.total - 1 || !!after
                    }
                    selecting={selecting}
                    selected={selected.has(r.id)}
                    arrived={r.id === arrivedId}
                    landed={r.id === landed}
                    showCategory={showCategory}
                    showBalance={showBalance}
                    onTap={() => (selecting ? onToggleSelect(r.id) : onEdit(r))}
                    onMenu={(x, y) => setMenu({ x, y, row: r })}
                  />
                </>
              ) : (
                <div className={classes.placeholder} aria-busy="true">
                  <VisuallyHidden>{t("register.loadingRow")}</VisuallyHidden>
                  <span />
                  <span />
                </div>
              )}
              {after && markLine(after)}
            </div>
          );
        })}
      </div>
      <RegisterRowMenu
        menu={menu}
        onClose={() => setMenu(null)}
        selected={selected}
        onEdit={onEdit}
        onDuplicate={onDuplicate}
        onOtherSide={onOtherSide}
        onDelete={onDelete}
        onToggleStatus={onToggleStatus}
        onSaveTemplate={onSaveTemplate}
        onMove={onMove}
        onBulkMerge={onBulkMerge}
        onBulkMove={onBulkMove}
        onBulkEdit={onBulkEdit}
        onBulkDelete={onBulkDelete}
      />
    </div>
  );
}

/**
 * The day of the row under the top bar, held there once its own header has
 * scrolled under the bar, and pushed up by the next day's header as it comes,
 * so the two never show at once. Read from the page on each scroll, so only
 * this strip draws again as the list moves.
 */
function HeldDay({ title }: { title: (iso: string) => string }) {
  const [held, setHeld] = useState<{ day: string; shift: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const read = () => {
      const bar = document.querySelector(".mantine-AppShell-header")?.getBoundingClientRect();
      const top = bar?.bottom ?? 52;
      const h = ref.current?.offsetHeight ?? 31;
      const first = document.querySelector<HTMLElement>("[data-day]");
      // Not while the list's first header is still in its own place.
      if (!first || first.getBoundingClientRect().top >= top) return setHeld(null);
      // The row just under the bar; the strip lets the pointer through.
      const under = document
        .elementsFromPoint(window.innerWidth / 2, top + 1)
        .find((el): el is HTMLElement => el instanceof HTMLElement && !!el.dataset.day);
      if (!under) return setHeld(null);
      // The next day's header, once it reaches the strip, pushes it up.
      let shift = 0;
      for (const head of document.querySelectorAll<HTMLElement>("[data-day-head]")) {
        const y = head.getBoundingClientRect().top;
        if (y > top) {
          shift = Math.min(0, y - top - h);
          break;
        }
      }
      setHeld({ day: under.dataset.day!, shift });
    };
    read();
    window.addEventListener("scroll", read, { passive: true });
    window.addEventListener("resize", read);
    return () => {
      window.removeEventListener("scroll", read);
      window.removeEventListener("resize", read);
    };
  }, []);
  return (
    <div
      ref={ref}
      className={`${classes.dayHead} ${classes.dayHeld}`}
      style={
        held
          ? { transform: held.shift ? `translateY(${held.shift}px)` : undefined }
          : { visibility: "hidden" }
      }
      aria-hidden
    >
      {/* A space while it waits for a day: a header's height all the same. */}
      <span>{held ? title(held.day) : "\u00a0"}</span>
    </div>
  );
}

/** One transaction: a button, so a tap opens it and a long press its menu. */
function PhoneRow({
  row,
  who,
  fmt,
  future,
  ends,
  selecting,
  selected,
  arrived,
  landed,
  showCategory,
  showBalance,
  onTap,
  onMenu,
}: {
  row: RegisterRow;
  who?: string;
  fmt: MoneyFormat;
  future: boolean;
  ends: boolean;
  selecting: boolean;
  selected: boolean;
  arrived: boolean;
  landed: boolean;
  showCategory: boolean;
  showBalance: boolean;
  onTap: () => void;
  onMenu: (x: number, y: number) => void;
}) {
  const { t } = useTranslation();
  const fmtDate = useDateFormat();
  // A long press opens the menu, and the tap that ends it does nothing more.
  // On touch a long press often ends with no click at all, so each press
  // starts clean: the next tap must not be swallowed.
  const pressed = useRef(false);
  const press = useLongPress(
    (e) => {
      pressed.current = true;
      const p = "touches" in e ? e.touches[0] : e;
      onMenu(p?.clientX ?? 0, p?.clientY ?? 0);
    },
    {
      threshold: 500,
      cancelOnMove: true,
      onStart: () => {
        pressed.current = false;
      },
      // A finger lifted after a long press would go on to a mouse down and a
      // click, and the mouse down closes the menu it just opened.
      onFinish: (e) => {
        if (e.type === "touchend" && e.cancelable) e.preventDefault();
      },
    },
  );
  const uncategorised = row.transferId == null && !row.isSplit && !row.categoryName;
  const category =
    row.transferId != null
      ? t("transfers.transfer")
      : row.isSplit
        ? t("transactions.split")
        : (row.categoryName ?? t("register.needsCategory"));
  const Status = STATUS_MARK[row.status];
  const attachments = row.attachmentCount ?? 0;

  return (
    <UnstyledButton
      {...press}
      className={`${classes.row}${arrived ? " cb-row-arrived" : ""}`}
      data-row-id={row.id}
      data-ends={ends || undefined}
      data-selected={selected || undefined}
      data-landed={landed || undefined}
      aria-pressed={selecting ? selected : undefined}
      onClick={() => {
        if (pressed.current) {
          pressed.current = false;
          return;
        }
        onTap();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        // A browser that answers a long press with this, then a click: the
        // click must not open the row as well.
        pressed.current = true;
        onMenu(e.clientX, e.clientY);
      }}
      // Enter or Space after the menu key is a fresh press.
      onKeyDown={() => {
        pressed.current = false;
      }}
    >
      {/* What the button's pressed state says, drawn: not a second control. */}
      {selecting && <Checkbox.Indicator className={classes.check} size="sm" checked={selected} />}
      <span className={classes.rowBody}>
        <span className={classes.l1}>
          <span className={classes.payee} data-cb-sensitive>
            {row.transferId != null ? (
              <IconArrowsExchange size={15} stroke={2} style={{ flexShrink: 0 }} aria-hidden />
            ) : row.fromMail ? (
              <IconMail
                size={15}
                style={{ flexShrink: 0, opacity: 0.6 }}
                aria-label={t("register.fromMail")}
              />
            ) : null}
            <span className={who ? undefined : classes.noPayee}>
              {who || t("register.noPayee")}
            </span>
          </span>
          <span
            className={classes.amount}
            style={{ color: amountColor(row.amount) }}
            data-cb-sensitive
          >
            {formatMinor(row.amount, fmt)}
          </span>
        </span>
        <span className={classes.l2}>
          {/* Two lines at most, as the mockup; the whole line is in the row it opens. */}
          <span className={classes.x} data-truncate-ok>
            {future && (
              <>
                <IconClock size={12} aria-label={t("register.future")} />{" "}
              </>
            )}
            <span className={future ? classes.future : undefined}>{fmtDate(row.date)}</span>
            {/* Without the category column a card still says it needs one, or
                is a transfer or a split: as the desktop's flag does. */}
            {(showCategory || row.transferId != null || row.isSplit || uncategorised) && (
              <>
                {" · "}
                <span className={classes.category} data-attention={uncategorised || undefined}>
                  {category}
                </span>
              </>
            )}
            {row.memo && (
              <span data-cb-sensitive>
                {" · "}
                {row.memo}
              </span>
            )}
            {/* Muted text in the clamped line, as the mockup's: a pill would
                take a third line. */}
            {row.tags.length > 0 && (
              <span className={classes.tag}>
                {" · "}
                {row.tags.map((tag) => `#${tag}`).join(" ")}
              </span>
            )}
          </span>
          {(showBalance || Status || attachments > 0) && (
            <span className={classes.balanceSmall}>
              {attachments > 0 && <IconPaperclip size={13} aria-label={t("attachments.count")} />}
              {Status && <Status size={13} stroke={2} aria-label={t(`status.${row.status}`)} />}
              {showBalance && (
                <span data-cb-sensitive style={{ color: negativeOnlyColor(row.runningBalance) }}>
                  {formatMinor(row.runningBalance, fmt)}
                </span>
              )}
            </span>
          )}
        </span>
      </span>
    </UnstyledButton>
  );
}
