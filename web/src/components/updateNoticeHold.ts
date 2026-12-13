import { useEffect, useSyncExternalStore } from "react";

// The new-version notice sits at the bottom of the screen, where the
// register's selection bar is (#784). While rows are picked the notice steps
// aside, and it comes back once the selection is gone.

let holds = 0;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Keeps the new-version notice out of the way while `on` is true. */
export function useHoldUpdateNotice(on: boolean) {
  useEffect(() => {
    if (!on) return;
    holds++;
    notify();
    return () => {
      holds--;
      notify();
    };
  }, [on]);
}

/** Whether something on the page has asked the notice to step aside. */
export function useUpdateNoticeHeld(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => holds > 0,
    () => false,
  );
}
