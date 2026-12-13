import type { ReactNode } from "react";

import { WidgetErrorBoundary } from "../WidgetErrorBoundary";
import { AccountSection } from "./AccountSection";
import { AccountsSection } from "./AccountsSection";
import { BaseAttention } from "./BaseAttention";
import { BaseFigures } from "./BaseFigures";
import { BudgetSection } from "./BudgetSection";
import { CashflowSection } from "./CashflowSection";
import { CategorySection } from "./CategorySection";
import { ForecastSection } from "./ForecastSection";
import { GoalsSection } from "./GoalsSection";
import { LatestSection } from "./LatestSection";
import { NetWorthSection } from "./NetWorthSection";
import { NoteSection } from "./NoteSection";
import { PinBand } from "./PinBand";
import { SpendingMapSection } from "./SpendingMapSection";
import { SpendingSection } from "./SpendingSection";
import { UpcomingSection } from "./UpcomingSection";
import classes from "./base.module.css";
import { type DashboardSections, type PlacedSection, keyOf, rowColumns } from "./sections";

/** The props every section gets: the wallet, and its own settings. */
export interface SectionProps {
  walletId: number;
  config?: Record<string, unknown>;
  /** On the phone's dashboard (#922): its content as a card of two-line rows. */
  phone?: boolean;
  /** Opens Edit sections on this section's settings (Custom only). */
  onEdit?: () => void;
}

function renderSection(s: PlacedSection, walletId: number, onEdit?: () => void): ReactNode {
  const props: SectionProps = { walletId, config: s.config, onEdit };
  switch (s.type) {
    case "cashflow":
      return <CashflowSection {...props} />;
    case "forecast":
      return <ForecastSection {...props} />;
    case "spending":
      return <SpendingSection {...props} />;
    case "budget":
      return <BudgetSection {...props} />;
    case "accounts":
      return <AccountsSection {...props} />;
    case "upcoming":
      return <UpcomingSection {...props} />;
    case "latest":
      return <LatestSection {...props} />;
    case "goals":
      return <GoalsSection {...props} />;
    case "networth":
      return <NetWorthSection {...props} />;
    case "spendingMap":
      return <SpendingMapSection {...props} />;
    case "note":
      return <NoteSection {...props} />;
    case "account":
      return <AccountSection {...props} />;
    case "category":
      return <CategorySection {...props} />;
  }
}

/**
 * The Base dashboard (#814): the month's figures, the things to look at, then
 * the sections in rows. Each part reads its own data and fails on its own: one
 * that cannot load says so in its place and the rest stays.
 */
export function BaseDashboard({
  walletId,
  layout,
  onEditSection,
}: {
  walletId: number;
  layout: DashboardSections;
  /** Custom: open Edit sections on one section's settings, by its key. */
  onEditSection?: (key: string) => void;
}) {
  return (
    <div className={classes.page} data-testid="base-dashboard">
      {!layout.figuresHidden && (
        <WidgetErrorBoundary>
          <BaseFigures walletId={walletId} />
        </WidgetErrorBoundary>
      )}
      {/* Mine (#903): the user's pins, under the month's figures. */}
      <WidgetErrorBoundary>
        <PinBand walletId={walletId} />
      </WidgetErrorBoundary>
      <WidgetErrorBoundary>
        <BaseAttention walletId={walletId} />
      </WidgetErrorBoundary>
      {layout.rows.map((row, i) => {
        const shown = row.sections.filter((s) => !s.hidden);
        if (shown.length === 0) return null;
        return (
          <div key={i} className={classes.row} style={{ gridTemplateColumns: rowColumns(row) }}>
            {shown.map((s) => (
              <WidgetErrorBoundary key={keyOf(s)}>
                {renderSection(s, walletId, onEditSection && (() => onEditSection(keyOf(s))))}
              </WidgetErrorBoundary>
            ))}
          </div>
        );
      })}
    </div>
  );
}
