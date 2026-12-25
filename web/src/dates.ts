// Date display helpers. Transaction dates are stored as ISO `YYYY-MM-DD`; the
// user's preference controls how they are rendered throughout the app.

import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import { useAuth } from "./auth/AuthProvider";

export const DATE_FORMATS = ["iso", "dmy", "mdy", "long"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

/**
 * Format an ISO `YYYY-MM-DD` date according to the given preference. "long"
 * spells the month in `lang`, the app's language, not the browser's.
 */
export function formatDate(iso: string, fmt?: string, lang?: string): string {
  if (!iso || iso.length < 10) return iso;
  const [y, m, d] = iso.slice(0, 10).split("-");
  switch (fmt) {
    case "dmy":
      return `${d}/${m}/${y}`;
    case "mdy":
      return `${m}/${d}/${y}`;
    case "long":
      return new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString(lang);
    case "iso":
    default:
      return `${y}-${m}-${d}`;
  }
}

/** The day an RFC3339 instant falls on here, as YYYY-MM-DD. */
export const localDay = (iso: string) => new Date(iso).toLocaleDateString("sv");

/**
 * A month name as a title: its first letter upper case, the rest as the
 * language writes it. CSS `capitalize` would turn "octubre de 2026" into
 * "Octubre De 2026".
 */
export function asTitle(s: string, lang?: string): string {
  return s.charAt(0).toLocaleUpperCase(lang) + s.slice(1);
}

/**
 * useDateFormat returns a formatter bound to the current user's preference.
 * The same function until the preference or the language changes: the
 * register builds its columns from it, and a new one each render remounted
 * every cell on every render (#878).
 */
export function useDateFormat(): (iso: string) => string {
  const { user } = useAuth();
  const { i18n } = useTranslation();
  const fmt = user?.preferences?.dateFormat;
  const lang = i18n.language;
  return useCallback((iso: string) => formatDate(iso, fmt, lang), [fmt, lang]);
}
