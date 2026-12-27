import { afterEach, expect, it, vi } from "vitest";

import { ApiError } from "./api/client";
import { askReconciled } from "./askReconciled";

afterEach(() => document.body.replaceChildren());

const refused = () =>
  Promise.reject(new ApiError(409, "no", "touches_reconciled", { count: 1, accounts: [] }));

// A button at work is disabled, which takes the focus from it.
it.each([
  ["gives the focus back to the button pressed once it works again", false],
  ["leaves the focus where the reader put it meanwhile", true],
])("%s", async (_name, movedOn) => {
  const [pressed, other] = ["Apply", "Other"].map((name) => {
    const b = document.body.appendChild(document.createElement("button"));
    b.textContent = name;
    return b;
  });
  pressed.focus();
  const sent = askReconciled(refused, () => {
    pressed.blur();
    pressed.disabled = true;
    return Promise.resolve(false);
  });
  expect(await sent).toBeNull();
  if (movedOn) other.focus();
  setTimeout(() => (pressed.disabled = false), 120);
  if (movedOn) await new Promise((done) => setTimeout(done, 250));
  await vi.waitFor(() => expect(document.activeElement).toBe(movedOn ? other : pressed));
});
