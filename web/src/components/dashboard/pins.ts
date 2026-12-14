// What the dashboard's pins (#903) are, apart from React: which item a pin
// names, and a report's query string written one way so the same report is
// recognised however its URL orders its parameters.
import type { DashboardPin, DashboardPinInput } from "../../api/client";
import { type ReportState, reportStateToParams } from "../reports/reportState";

/** How many pins a user has in a wallet: two rows of three. The server holds it too. */
export const MAX_PINS = 6;

/** The item a page offers to pin. */
export type PinTarget =
  { kind: "account" | "budget" | "goal"; id: number } | { kind: "report"; report: string };

/** A query string with its parameters sorted, so two orders compare equal. */
export function normalSearch(search: string): string {
  const p = new URLSearchParams(search);
  p.sort();
  return p.toString();
}

/**
 * A report as a pin keeps it: the page's state with the tab always written,
 * since the default report's URL is empty and a pin needs something to name.
 */
export function reportPin(state: ReportState): string {
  return normalSearch(
    new URLSearchParams({ tab: state.tab, ...reportStateToParams(state) }).toString(),
  );
}

/** The pin's own target id, for the three kinds that name a row. */
export function pinTargetId(p: DashboardPin): number | undefined {
  return p.kind === "account" ? p.accountId : p.kind === "budget" ? p.categoryId : p.goalId;
}

/** What a pin points at, to pin it again (an unpin undone). */
export function pinTargetOf(p: DashboardPin): PinTarget {
  return p.kind === "report"
    ? { kind: "report", report: p.report ?? "" }
    : { kind: p.kind, id: pinTargetId(p) ?? 0 };
}

/** The user's pin of this item, if there is one. */
export function findPin(
  pins: readonly DashboardPin[],
  target: PinTarget,
): DashboardPin | undefined {
  return pins.find((p) =>
    p.kind !== target.kind
      ? false
      : target.kind === "report"
        ? normalSearch(p.report ?? "") === normalSearch(target.report)
        : pinTargetId(p) === target.id,
  );
}

/** The request body that pins the item. */
export function pinInput(target: PinTarget): DashboardPinInput {
  switch (target.kind) {
    case "account":
      return { kind: "account", accountId: target.id };
    case "budget":
      return { kind: "budget", categoryId: target.id };
    case "goal":
      return { kind: "goal", goalId: target.id };
    case "report":
      return { kind: "report", report: target.report };
  }
}
