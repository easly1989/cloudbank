import { WidgetErrorBoundary } from "../WidgetErrorBoundary";
import { PhoneAttention } from "./BaseAttention";
import { BaseFigures } from "./BaseFigures";
import { LatestSection } from "./LatestSection";
import { PinBand } from "./PinBand";
import classes from "./PhoneDashboard.module.css";
import { SpendingSection } from "./SpendingSection";
import { UpcomingSection } from "./UpcomingSection";

/**
 * Base on a phone (#922, Dashboard A of the #824 mockup): the month's figures,
 * the user's pins (#903), the things to look at, then the latest transactions, what is scheduled next
 * and the month's spending, one under the other. The cash flow, the 30-day
 * forecast, the budget and the accounts are not in the mockup's phone screen:
 * they stay on the desktop, and Budget and Accounts are a tap away in Menu.
 */
export function PhoneDashboard({ walletId }: { walletId: number }) {
  return (
    <div className={classes.page} data-testid="base-dashboard" data-phone>
      <WidgetErrorBoundary>
        <BaseFigures walletId={walletId} phone />
      </WidgetErrorBoundary>
      <WidgetErrorBoundary>
        <PinBand walletId={walletId} />
      </WidgetErrorBoundary>
      <WidgetErrorBoundary>
        <PhoneAttention walletId={walletId} />
      </WidgetErrorBoundary>
      <WidgetErrorBoundary>
        <LatestSection walletId={walletId} phone />
      </WidgetErrorBoundary>
      <WidgetErrorBoundary>
        <UpcomingSection walletId={walletId} phone />
      </WidgetErrorBoundary>
      <WidgetErrorBoundary>
        <SpendingSection walletId={walletId} phone />
      </WidgetErrorBoundary>
    </div>
  );
}
