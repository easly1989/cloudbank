import { Suspense, lazy, useMemo, useState, type ReactNode } from "react";

import { TourContext, type TourContextValue } from "./tourContext";
import { TOURS, type TourId } from "./tours";

// The visual overlay is loaded only when a tour actually runs, so the tour
// machinery stays out of the initial bundle.
const TourOverlay = lazy(() => import("./TourOverlay"));

/**
 * The page tours. A tour runs only when the reader asks for it, from the ? in
 * the page's bar (#821): a card offering it on a first visit covered the page
 * the reader came to use.
 */
export function OnboardingTourProvider({ children }: { children: ReactNode }) {
  const [running, setRunning] = useState<TourId | null>(null);
  const value = useMemo<TourContextValue>(() => ({ start: setRunning }), []);

  return (
    <TourContext.Provider value={value}>
      {children}
      {running && (
        <Suspense fallback={null}>
          <TourOverlay steps={TOURS[running]} onClose={() => setRunning(null)} />
        </Suspense>
      )}
    </TourContext.Provider>
  );
}
