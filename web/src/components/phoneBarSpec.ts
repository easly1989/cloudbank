import { type Icon, IconSearch } from "@tabler/icons-react";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";

import type { TourId } from "../onboarding/tours";

// The phone's bottom bar (#825, the #824 mockup): Menu, Search, the page's main
// action raised in the middle, the Filters slot and More. The bar belongs to
// the frame; what is in it belongs to the page, which says so by calling
// usePhoneBar (PageHeader does it for the pages that have one). The frame never
// needs to know which pages exist.

/** One thing the bar does: a button in a slot, or a row in More. */
export type BarAction = {
  /** Its whole name: the screen reader's, and the row's title in More. */
  label: string;
  /** The word under the icon in the bar, when the whole name is too long. */
  short?: string;
  icon: Icon;
  onClick?: () => void;
  /** A link instead of a click. */
  to?: string;
  disabled?: boolean;
  /** A number on the icon: filters on, rows waiting. */
  count?: number;
  /** In More, a line under the title. */
  hint?: string;
  /** The tour step that points at it. */
  tour?: string;
  /** A slot whose sheet is open (the register's filters, #921): marked as Menu and More are. */
  open?: boolean;
};

/**
 * What a page puts in the bar. Left out (undefined), a slot takes the frame's
 * default: Add transaction in the middle, the wallet-wide search in Search.
 * `null` leaves it empty on purpose.
 */
export type PhoneBarSpec = {
  main?: BarAction | null;
  search?: BarAction | null;
  filters?: BarAction | null;
  /** The page's header actions that do not fit; More adds Hide amounts and the tour. */
  more?: (BarAction | false | null | undefined)[];
  tour?: TourId;
};

type Entry = { owner: object; spec: PhoneBarSpec };

let current: Entry | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Put a page's spec in the bar; the last page to say something wins. */
export function setPhoneBar(owner: object, spec: PhoneBarSpec) {
  current = { owner, spec };
  notify();
}

/** Take a page's spec out, unless another page has put its own in since. */
export function clearPhoneBar(owner: object) {
  if (current?.owner !== owner) return;
  current = null;
  notify();
}

/**
 * The page's bar, kept up to date on every render so its handlers are never
 * stale. Only the bar reads it, so a page saying the same thing again costs
 * the bar one render and the page nothing.
 */
export function usePhoneBar(spec: PhoneBarSpec) {
  const [owner] = useState(() => ({}));
  useLayoutEffect(() => setPhoneBar(owner, spec));
  useLayoutEffect(() => () => clearPhoneBar(owner), [owner]);
}

/** What the page under the bar asked for, or null when it asked nothing. */
export function usePhoneBarSpec(): PhoneBarSpec | null {
  return useSyncExternalStore(
    subscribe,
    () => current?.spec ?? null,
    () => null,
  );
}

/** The page's spec over the frame's: a slot the page left out keeps the frame's. */
export function mergeBar(base: PhoneBarSpec, page: PhoneBarSpec | null): PhoneBarSpec {
  const out: PhoneBarSpec = { ...base };
  if (!page) return out;
  for (const key of Object.keys(page) as (keyof PhoneBarSpec)[]) {
    if (page[key] !== undefined) Object.assign(out, { [key]: page[key] });
  }
  return out;
}

/** Search for a page with its own find field: the bar's button takes you to it. */
export function focusField(selector: string) {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return;
  el.scrollIntoView({ block: "center" });
  el.focus();
}

/**
 * The Search slot of a list page: its own find field (ListToolbar's), when it
 * has rows. The field is out of sight on a phone until this focuses it, so the
 * page's tour points here.
 */
export function findInList(label: string, short: string): BarAction {
  return {
    label,
    short,
    icon: IconSearch,
    tour: "list-find",
    onClick: () => focusField("[data-list-search]"),
  };
}
