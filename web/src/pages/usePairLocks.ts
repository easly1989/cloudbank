import { useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import type { DuplicatePair, ReviewTxn } from "../api/client";
import { pairAnchor } from "../components/unusualData";

/** A choice being sent: the button that shows it, and the pairs that wait for it. */
interface Lock {
  button: string;
  holds: (p: DuplicatePair) => boolean;
}

// A second click meant for a pair that just left would land on the one that moved
// into its place.
const MOVED_MS = 500;
// How long a question or a window may take to close and let go of the focus.
const FOCUS_TRIES = 10;

export const anchorOf = (p: DuplicatePair) => pairAnchor(p.a.id, p.b.id);

/** The pairs with this row, or with the other side of its transfer. */
export const withRow = (tx: ReviewTxn) => (p: DuplicatePair) =>
  [p.a, p.b].some(
    (r) => r.id === tx.id || (tx.transferId != null && r.transferId === tx.transferId),
  );

/** Where the focus goes when a pair leaves with nothing after or before it. */
export const REVIEW_END = "data-review-end";

/**
 * Focuses the first of these that is there and works, unless the reader has moved
 * on. A dialog that is closing still has the focus: this waits for it.
 */
function focusFirst(find: () => (HTMLElement | null | undefined)[], tries = FOCUS_TRIES) {
  const at = document.activeElement;
  if (at && at !== document.body) {
    if (tries > 0 && at.closest('[role="dialog"]'))
      setTimeout(() => focusFirst(find, tries - 1), 50);
    return;
  }
  find()
    .find((el) => el?.isConnected && !el.matches(":disabled"))
    ?.focus({ preventScroll: true });
}

/**
 * Locks a possible duplicate from the moment a choice is made on it until it has
 * left the list, or the choice has failed (#1044). Each choice has a lock of its
 * own, so several can be on their way at once.
 */
export function usePairLocks() {
  const [locks, setLocks] = useState<Lock[]>([]);
  // The same, at once: two clicks can come before the page is drawn again.
  const held = useRef<Lock[]>([]);
  // The pairs whose choice took the focus with it, and the cards around each.
  const watched = useRef<{ lock: Lock; anchor: string; near: string[]; pressed?: HTMLElement }[]>(
    [],
  );
  const movedAt = useRef(-MOVED_MS);

  const isLocked = (p: DuplicatePair) => locks.some((l) => l.holds(p));

  /**
   * Locks the pairs; the answer unlocks them. Null when one of `pairs` waits for
   * another choice already.
   */
  const lock = (
    button: string,
    pairs: DuplicatePair[],
    holds: (p: DuplicatePair) => boolean,
  ): (() => void) | null => {
    if (held.current.length > 0 && pairs.some((p) => held.current.some((l) => l.holds(p))))
      return null;
    const mine: Lock = { button, holds };
    held.current = [...held.current, mine];
    setLocks(held.current);
    if (pairs.length === 1) {
      const anchor = anchorOf(pairs[0]);
      const cards = [...document.querySelectorAll('[id^="pair-"]')].map((c) => c.id);
      const i = cards.indexOf(anchor);
      if (i >= 0)
        watched.current.push({
          lock: mine,
          anchor,
          near: [...cards.slice(i + 1), ...cards.slice(0, i).reverse()],
        });
    }
    return () => {
      held.current = held.current.filter((l) => l !== mine);
      setLocks(held.current);
    };
  };

  // A button that is waiting is disabled and loses the focus. When its pair has
  // left, the next one gets it; when it works again, the button does.
  useLayoutEffect(() => {
    watched.current = watched.current.filter((w) => {
      const card = document.getElementById(w.anchor);
      if (!card) {
        movedAt.current = performance.now();
        focusFirst(() => [
          ...w.near.map((id) => document.getElementById(id)),
          document.querySelector<HTMLElement>(`[${REVIEW_END}]`),
        ]);
        return false;
      }
      w.pressed ??= card.querySelector<HTMLElement>("button[data-loading]") ?? undefined;
      if (locks.includes(w.lock) || held.current.includes(w.lock)) return true;
      focusFirst(() => [w.pressed]);
      return false;
    });
  });

  /** For the pairs' onClickCapture. The keyboard's clicks have no detail, and pass. */
  const ignoreStray = (e: MouseEvent) => {
    if (e.detail === 0 || performance.now() - movedAt.current > MOVED_MS) return;
    e.preventDefault();
    e.stopPropagation();
  };

  return {
    lock,
    isLocked,
    /** Whether this button's choice is on its way. */
    isSending: (button: string) => locks.some((l) => l.button === button),
    anyLocked: locks.length > 0,
    ignoreStray,
  };
}
