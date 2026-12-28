import { useCallback, useState } from "react";

// usePersistentBool keeps a boolean in localStorage so a choice, such as a section's
// open/closed state, survives reloads (and is per-browser, like the register column choices).
export function usePersistentBool(key: string, initial: boolean): [boolean, (v: boolean) => void] {
  const [val, setVal] = useState<boolean>(() => {
    try {
      const s = localStorage.getItem(key);
      return s === null ? initial : s === "1";
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (v: boolean) => {
      setVal(v);
      try {
        localStorage.setItem(key, v ? "1" : "0");
      } catch {
        /* storage unavailable (private mode) — keep in-memory only */
      }
    },
    [key],
  );
  return [val, set];
}
