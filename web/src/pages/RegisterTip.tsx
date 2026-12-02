import { useMediaQuery } from "@mantine/hooks";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from "react";

import type { Preferences } from "../api/auth";
import type { RegisterRow } from "../api/client";
import type { MoneyFormat } from "../money";
import { usePrivacy } from "../privacy";
import { TipCard, type Tip } from "./RegisterTipCard";

// What the register shows when the pointer rests on a row (#878): the text a
// cell cuts off, the whole transaction, or nothing. One tip for the whole
// ledger, found from the element under the pointer, so the rows the virtual
// list keeps mounting and unmounting carry nothing but two data attributes:
// `data-tip` (the column's name) on a text that can be cut, `data-row-id` on
// the row.

export type TipKind = "none" | "text" | "row";

export interface TipPrefs {
  kind: TipKind;
  /** How long the pointer rests before it shows, in ms. */
  delay: number;
  /** Shown on the row the keyboard cursor stops on, too. */
  keys: boolean;
}

export const TIP_DELAYS = [250, 500, 900] as const;

export function tipPrefs(p?: Preferences): TipPrefs {
  return {
    kind: p?.registerTip ?? "text",
    delay: p?.registerTipDelay ?? 500,
    keys: p?.registerTipKeys ?? true,
  };
}

const cut = (el: HTMLElement) => el.scrollWidth > el.clientWidth + 1;

// Which text or row an element is, by its row and its place in the row: a
// render can give a cell new nodes under a pointer that has not moved.
function keyOf(el: HTMLElement) {
  const row = el.closest<HTMLElement>("[data-row-id]");
  if (!row) return `${el.dataset.tip}:${el.textContent}`;
  if (row === el) return row.dataset.rowId ?? "";
  return `${row.dataset.rowId}:${[...row.querySelectorAll("[data-tip]")].indexOf(el)}`;
}

/**
 * The tip's handlers for the ledger, and the tip itself. `onKey` goes before
 * the ledger's own key handling; `node` goes anywhere in the page.
 */
export function useRegisterTip({
  ledgerRef,
  rows,
  cursorId,
  prefs,
  fmt,
  who,
}: {
  ledgerRef: RefObject<HTMLDivElement | null>;
  rows: RegisterRow[];
  cursorId: number | null;
  prefs: TipPrefs;
  fmt: MoneyFormat;
  /** The name a row leads with: its payee, or the other account of a transfer. */
  who: (row: RegisterRow) => string | undefined;
}) {
  const hover = useMediaQuery("(hover: hover)") ?? false;
  const hidden = usePrivacy();
  const on = prefs.kind !== "none" && hover && !hidden;
  const [tip, setTip] = useState<Tip | null>(null);
  const timer = useRef(0);
  // The text or row it is waiting to show, or showing.
  const aimed = useRef("");
  // Its element now: a render can replace a cell's nodes under a still pointer.
  const aimedEl = useRef<HTMLElement | null>(null);
  const byKey = useRef(false);

  const hide = () => {
    window.clearTimeout(timer.current);
    if (aimed.current === "") return;
    aimed.current = "";
    setTip(null);
  };

  const show = (el: HTMLElement) => {
    if (prefs.kind === "text") {
      setTip({ kind: "text", el, label: el.dataset.tip ?? "", text: el.textContent ?? "" });
      return;
    }
    const row = rows.find((r) => r.id === Number(el.dataset.rowId));
    if (row) setTip({ kind: "row", el, row });
  };

  const arm = (el: HTMLElement) => {
    window.clearTimeout(timer.current);
    aimed.current = keyOf(el);
    aimedEl.current = el;
    timer.current = window.setTimeout(() => aimedEl.current && show(aimedEl.current), prefs.delay);
  };

  // What the pointer is over: a cut text, or a row.
  const target = (from: HTMLElement) => {
    if (prefs.kind === "text") {
      const el = from.closest<HTMLElement>("[data-tip]");
      return el && cut(el) ? el : null;
    }
    return from.closest<HTMLElement>("[data-row-id]");
  };

  const onMouseOver = (e: MouseEvent) => {
    if (!on) return;
    const el = target(e.target as HTMLElement);
    if (el && keyOf(el) === aimed.current) {
      // The same text on new nodes: the tip follows them.
      if (el !== aimedEl.current) {
        aimedEl.current = el;
        if (tip) setTip({ ...tip, el });
      }
      return;
    }
    hide();
    if (el) arm(el);
  };

  // The arrows move the cursor; the tip follows it once it has landed.
  const onKey = (e: KeyboardEvent) => {
    hide();
    byKey.current = ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key);
    // A key that did not move the cursor (at either end) must not leave the
    // next move by other means (a save, a refresh) opening a tip.
    if (byKey.current) window.setTimeout(() => (byKey.current = false), 200);
  };

  useEffect(() => {
    if (!byKey.current || !on || !prefs.keys || cursorId == null) return;
    byKey.current = false;
    window.clearTimeout(timer.current);
    // After the delay, the row the cursor went to has scrolled into view.
    timer.current = window.setTimeout(() => {
      const rowEl = ledgerRef.current?.querySelector<HTMLElement>(`[data-row-id="${cursorId}"]`);
      if (!rowEl) return;
      const el =
        prefs.kind === "text"
          ? [...rowEl.querySelectorAll<HTMLElement>("[data-tip]")].find(cut)
          : rowEl;
      if (!el) return;
      aimed.current = keyOf(el);
      aimedEl.current = el;
      show(el);
    }, prefs.delay);
    // show reads the rows of this render, which is the one the cursor moved in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursorId]);

  useEffect(() => () => window.clearTimeout(timer.current), []);
  // Turned off, or privacy mode came on, while one was showing.
  useEffect(() => {
    if (!on) hide();
  }, [on]);

  // Escape takes it away from anywhere, not only from the focused ledger
  // (WCAG 1.4.13): the pointer cannot reach it to close it.
  useEffect(() => {
    if (!tip) return;
    const onEscape = (e: globalThis.KeyboardEvent) => e.key === "Escape" && hide();
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [tip]);

  return {
    handlers: {
      onMouseOver,
      onMouseLeave: hide,
      // A click moves the cursor too, and must not open a tip there.
      onMouseDown: () => {
        byKey.current = false;
        hide();
      },
      onContextMenu: hide,
      onScroll: hide,
      onBlur: hide,
    },
    onKey,
    node: tip && <TipCard tip={tip} fmt={fmt} who={who} />,
  };
}
