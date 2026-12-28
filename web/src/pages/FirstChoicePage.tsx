import { Alert } from "@mantine/core";
import { IconDeviceMobile, IconServer2 } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { startApp } from "../api/client";
import { ErrorMessage } from "../components/ErrorMessage";
import classes from "./FirstChoicePage.module.css";

// What each place gives: its row's name, the phone's answer, the server's.
const ROWS = [
  ["offline", "yes", "yes"],
  ["bothDevices", "no", "yes"],
  ["banks", "no", "yes"],
  ["backup", "onFile", "onServer"],
] as const;

/**
 * The Android app's first page (#1012, drawing 1B): where the accounts are.
 * Only the phone can be picked until the app can be linked to a server.
 */
export function FirstChoicePage() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const start = useMutation({
    mutationFn: () => startApp(i18n.language),
    onSuccess: async () => {
      // Who is in comes first: the other way round the sign-in page would show.
      await qc.invalidateQueries({ queryKey: ["me"] });
      await qc.invalidateQueries({ queryKey: ["setup-status"] });
    },
  });

  return (
    <main className={classes.start}>
      <div className={classes.brand}>
        <svg width="30" height="30" viewBox="0 0 24 24" aria-hidden>
          <path d="M7 18a4.6 4.4 0 0 1 0-9 5 4.5 0 0 1 11 2h1a3.5 3.5 0 0 1 0 7H7" />
        </svg>
        {t("app.name")}
      </div>
      <h1 className={classes.title}>{t("inApp.title")}</h1>
      <div className={classes.card}>
        <table className={classes.table}>
          <thead>
            <tr>
              <td />
              <th scope="col">
                <span>
                  <IconDeviceMobile size={24} stroke={1.6} aria-hidden />
                  {t("inApp.phone")}
                </span>
              </th>
              <th scope="col">
                <span>
                  <IconServer2 size={24} stroke={1.6} aria-hidden />
                  {t("inApp.server")}
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map(([row, phone, server]) => (
              <tr key={row}>
                <th scope="row">{t(`inApp.${row}`)}</th>
                <td>{t(`inApp.${phone}`)}</td>
                <td>{t(`inApp.${server}`)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <fieldset className={classes.choice}>
        <legend className={classes.hidden}>{t("inApp.choice")}</legend>
        <label>
          <input type="radio" name="where" defaultChecked />
          {t("inApp.phone")}
        </label>
        <label>
          <input type="radio" name="where" disabled aria-describedby="server-later" />
          {t("inApp.server")}
        </label>
      </fieldset>
      <p id="server-later" className={classes.why}>
        {t("inApp.serverLater")}
      </p>
      <div className={classes.space} />
      {start.error && (
        <Alert color="red">
          <ErrorMessage error={start.error} />
        </Alert>
      )}
      <button
        type="button"
        className={classes.go}
        onClick={() => start.mutate()}
        disabled={start.isPending}
      >
        {t("inApp.continue")}
      </button>
      <p className={classes.note}>{t("inApp.changeLater")}</p>
    </main>
  );
}
