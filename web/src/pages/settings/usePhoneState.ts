import { useEffect, useState } from "react";

/** What the Android app says of one of its parts (saveFile.ts). Nothing in a browser. */
export function usePhoneState<T>(
  watch: (tell: (state: T) => void) => () => void,
  change: (what: "state") => void,
) {
  const [state, setState] = useState<T>();
  useEffect(() => watch(setState), [watch]);
  // Behind another app the page may have missed something, and "today" may be over.
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === "visible") change("state");
    };
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [change]);
  return state;
}
