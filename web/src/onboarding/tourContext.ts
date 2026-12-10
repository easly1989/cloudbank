import { createContext, useContext } from "react";

import type { TourId } from "./tours";

export interface TourContextValue {
  /** Run a page's tour now: the ? in its header. */
  start: (id: TourId) => void;
}

export const TourContext = createContext<TourContextValue | undefined>(undefined);

export function useTour(): TourContextValue {
  const ctx = useContext(TourContext);
  if (!ctx) throw new Error("useTour must be used within an OnboardingTourProvider");
  return ctx;
}
