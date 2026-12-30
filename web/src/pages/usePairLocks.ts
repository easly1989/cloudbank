import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useSyncExternalStore, type MouseEvent } from "react";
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

/**
 * A wallet's locks. They outlive the page: a choice goes on when Review is left,
 * and its pair still waits when Review is opened again.
 */
class PairLocks {
  locks: Lock[] = [];
  private movedAt = -MOVED_MS;
  private listeners = new Set<() => void>();

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  read = () => this.locks;
  /** Says that a pair has left, so that the next click is not taken for its. */
  moved = () => {
    this.movedAt = performance.now();
  };
  justMoved = () => performance.now() - this.movedAt <= MOVED_MS;
  set(locks: Lock[]) {
    this.locks = locks;
    this.listeners.forEach((l) => l());
  }
}
// With the data they guard, which is the query client's.
const stores = new WeakMap<QueryClient, Map<number, PairLocks>>();
function locksOf(qc: QueryClient, walletId: number): PairLocks {
  let wallets = stores.get(qc);
  if (!wallets) stores.set(qc, (wallets = new Map()));
  let store = wallets.get(walletId);
  if (!store) wallets.set(walletId, (store = new PairLocks()));
  return store;
}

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
export function usePairLocks(walletId: number) {
  const store = locksOf(useQueryClient(), walletId);
  // As drawn. store.locks has them at once: two clicks can come before the page is
  // drawn again.
  const locks = useSyncExternalStore(store.subscribe, store.read);
  // The pairs whose choice took the focus with it, and the cards around each.
  const watched = useRef<{ lock: Lock; anchor: string; near: string[]; pressed?: HTMLElement }[]>(
    [],
  );

  const isLocked = (p: DuplicatePair) => locks.some((l) => l.holds(p));

  /**
   * Locks the pairs; the answer unlocks them. Null when one of `pairs` waits for
   * another choice already. `pressed` is the button that was used, when it is not
   * the pair's own.
   */
  const lock = (
    button: string,
    pairs: DuplicatePair[],
    holds: (p: DuplicatePair) => boolean,
    pressed?: HTMLElement,
  ): (() => void) | null => {
    if (store.locks.length > 0 && pairs.some((p) => store.locks.some((l) => l.holds(p))))
      return null;
    const mine: Lock = { button, holds };
    store.set([...store.locks, mine]);
    if (pairs.length === 1) {
      const anchor = anchorOf(pairs[0]);
      const cards = [...document.querySelectorAll('[id^="pair-"]')].map((c) => c.id);
      const i = cards.indexOf(anchor);
      if (i >= 0 || pressed)
        watched.current.push({
          lock: mine,
          anchor,
          near: [...cards.slice(i + 1), ...cards.slice(0, Math.max(i, 0)).reverse()],
          pressed,
        });
    }
    return () => store.set(store.locks.filter((l) => l !== mine));
  };

  // A button that is waiting is disabled and loses the focus. When its pair has
  // left, the next one gets it; when it works again, the button does.
  useLayoutEffect(() => {
    watched.current = watched.current.filter((w) => {
      const card = document.getElementById(w.anchor);
      if (!card && !w.pressed?.isConnected) {
        store.moved();
        focusFirst(() => [
          ...w.near.map((id) => document.getElementById(id)),
          document.querySelector<HTMLElement>(`[${REVIEW_END}]`),
        ]);
        return false;
      }
      w.pressed ??= card?.querySelector<HTMLElement>("button[data-loading]") ?? undefined;
      if (locks.includes(w.lock) || store.locks.includes(w.lock)) return true;
      focusFirst(() => [w.pressed]);
      return false;
    });
  });

  /** For the onClickCapture of what moves up. The keyboard's clicks have no detail, and pass. */
  const ignoreStray = (e: MouseEvent) => {
    if (e.detail === 0 || !store.justMoved()) return;
    e.preventDefault();
    e.stopPropagation();
  };

  return {
    lock,
    isLocked,
    /** Whether this button's choice is on its way. */
    isSending: (button: string) => locks.some((l) => l.button === button),
    anyLocked: locks.length > 0,
    moved: store.moved,
    ignoreStray,
  };
}
