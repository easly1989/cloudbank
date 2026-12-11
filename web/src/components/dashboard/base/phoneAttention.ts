// The things to look at on a phone (#922, Dashboard A of the #824 mockup):
// each line ends in a button named for where it goes. An overdue bill goes to
// its account's register; the other lines keep the desktop's destination, and
// one this does not know is simply "Open".

/** Where a line's button goes, and the i18n key of its name. */
export interface PhoneAction {
  to: string;
  label: string;
}

const NAMES: Record<string, string> = {
  "/review": "nav.review",
  "/budget": "nav.budget",
  "/goals": "nav.goals",
  "/insights": "nav.aiInsights",
  "/schedules": "nav.schedules",
};

/**
 * The button of one line. Overdue bills all in one account of the wallet open
 * that account's register; bills in several accounts, in none, or in one the
 * wallet no longer has (the register would quietly open another) have no
 * single register and keep Scheduled, as on the desktop.
 */
export function phoneAction(
  key: string,
  to: string,
  overdue: readonly { accountId?: number | null }[],
  accounts: ReadonlySet<number>,
): PhoneAction {
  if (key === "overdueBills" && overdue.length > 0) {
    const ids = new Set(overdue.map((b) => b.accountId ?? null));
    const [only] = ids;
    if (ids.size === 1 && only != null && accounts.has(only))
      return { to: `/transactions?account=${only}`, label: "dashboard.base.attention.toRegister" };
  }
  return { to, label: NAMES[to.split("?")[0]] ?? "settings.open" };
}
