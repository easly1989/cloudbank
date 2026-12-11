// The things to look at on a phone (#922, Dashboard A of the #824 mockup):
// each line ends in a button named for where it goes. An overdue bill goes to
// its account's register; the other lines keep the desktop's destination.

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
 * The button of one line. Overdue bills all in one account open that
 * account's register; bills in several accounts, or one with no account,
 * have no single register and keep Scheduled, as on the desktop.
 */
export function phoneAction(
  key: string,
  to: string,
  overdue: readonly { accountId?: number | null }[],
): PhoneAction {
  if (key === "overdueBills" && overdue.length > 0) {
    const accounts = new Set(overdue.map((b) => b.accountId ?? null));
    const [only] = accounts;
    if (accounts.size === 1 && only != null)
      return { to: `/transactions?account=${only}`, label: "dashboard.base.attention.toRegister" };
  }
  return { to, label: NAMES[to.split("?")[0]] ?? "nav.review" };
}
