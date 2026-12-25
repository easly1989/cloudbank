import { useMantineColorScheme } from "@mantine/core";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import { useAuth } from "./AuthProvider";

// useStoredLook applies the user's server-persisted language and theme on load
// and whenever they change. Each page frame calls it: a page can be opened
// straight from a link.
export function useStoredLook() {
  const { i18n } = useTranslation();
  const { user } = useAuth();
  const { setColorScheme } = useMantineColorScheme();
  useEffect(() => {
    if (user?.locale && user.locale !== i18n.resolvedLanguage) {
      void i18n.changeLanguage(user.locale);
    }
    if (user?.theme) setColorScheme(user.theme as "auto" | "light" | "dark");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.locale, user?.theme]);
}
