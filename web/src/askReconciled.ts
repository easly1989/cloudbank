import { ApiError, type ReconciledCount } from "./api/client";

/**
 * Sends a change that touches no more reconciled transactions than the reader
 * knows of. When there are more, the server changes nothing and says which: the
 * reader is asked, and a yes sends it again. Null when the answer is no.
 */
export async function askReconciled<T>(
  send: (known: number) => Promise<T>,
  ask: (found: ReconciledCount) => Promise<boolean>,
  known = 0,
): Promise<T | null> {
  const pressed = document.activeElement;
  for (;;) {
    try {
      return await send(known);
    } catch (err) {
      const found = err instanceof ApiError ? err.reconciled : undefined;
      if (!found) throw err;
      if (!(await ask(found))) {
        if (pressed instanceof HTMLElement && pressed !== document.body) giveFocusBack(pressed);
        return null;
      }
      known = found.count;
    }
  }
}

/**
 * A button is disabled while its change is being sent, and so loses the focus
 * before the question opens: the question cannot return it when it closes. This
 * waits for the button to work again, and gives up if the reader moves on.
 */
function giveFocusBack(pressed: HTMLElement, left = document.activeElement, tries = 10) {
  setTimeout(() => {
    if (!pressed.isConnected) return;
    if (document.activeElement !== left && document.activeElement !== document.body) return;
    pressed.focus();
    if (document.activeElement !== pressed && tries > 1) giveFocusBack(pressed, left, tries - 1);
  }, 50);
}
