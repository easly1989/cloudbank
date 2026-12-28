import { Alert } from "@mantine/core";
import { IconDeviceMobile, IconServer2 } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ChangeEvent, useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import {
  type AppRestore,
  applyAppRestore,
  checkAppRestore,
  discardAppRestore,
  getAppRestore,
} from "../api/appRestore";
import { startApp } from "../api/client";
import { ApiError } from "../api/core";
import { ErrorMessage } from "../components/ErrorMessage";
import classes from "./FirstChoicePage.module.css";
import { RestoreStep, StartFrame, type Step, type Why } from "./RestoreSteps";

// What each place gives: its row's name, the phone's answer, the server's.
const ROWS = [
  ["offline", "yes", "yes"],
  ["bothDevices", "no", "yes"],
  ["banks", "no", "yes"],
  ["backup", "onFile", "onServer"],
] as const;

/** The server does not read a larger file to its end, so its answer could be lost. */
const MOST = 16 * 2 ** 30;

/** The page for each of the server's codes. Any other error: the check did not end. */
const WHY: Record<string, Why> = {
  damaged: "damaged",
  not_backup: "damaged",
  unsafe: "damaged",
  too_large: "damaged",
  newer: "newer",
  no_accounts: "no_accounts",
  not_phone: "not_phone",
  disk_full: "disk_full",
  nothing_checked: "nothing_checked",
  in_use: "in_use",
};
const codeOf = (e: unknown) => (e instanceof ApiError ? e.code : undefined) ?? "";

/**
 * From a file to the accounts in it (#1043), and what of that is on the screen.
 * Null while the person has not chosen a file. The server keeps the outcome, so
 * a page or an app that was closed half way goes on from there.
 */
function useRestore(outcome?: AppRestore["outcome"]) {
  const navigate = useNavigate();
  const [step, setStep] = useState<Step | null>(
    outcome === "waiting"
      ? { at: "restoring" }
      : outcome === "undone"
        ? { at: "failed", why: "undone" }
        : null,
  );
  const task = useRef<AbortController>(undefined);
  // A file that is let go goes before the next one comes, or it would take that one along.
  const letGo = useRef<Promise<unknown>>(Promise.resolve());
  // Whether the phone's Back leads to the first page, and not out of the app.
  const pushed = useRef(false);

  const begin = () => {
    task.current?.abort();
    task.current = new AbortController();
    return task.current.signal;
  };
  const fail = (why: Why) => setStep({ at: "failed", why });
  const leave = () => {
    if (step?.at === "restoring") return; // nothing stops it any more
    begin();
    letGo.current = discardAppRestore().catch(() => {}); // the next start of the server does it
    setStep(null);
  };

  // The server ends, and the next one puts the backup in place. Until it answers no request does.
  const follow = async (signal: AbortSignal) => {
    while (!signal.aborted) {
      const now = await getAppRestore().catch(() => null);
      if (signal.aborted) return;
      if (now?.outcome === "done") {
        // All that the page knows is from before.
        localStorage.clear();
        sessionStorage.clear();
        location.replace("/");
        return;
      }
      if (now?.outcome === "undone") return fail("undone");
      if (now?.outcome === "none") return fail("nothing_checked");
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  };

  const check = async (file: File) => {
    const signal = begin();
    if (!pushed.current) {
      pushed.current = true;
      void navigate("/setup");
    }
    if (file.size > MOST) return fail("damaged");
    setStep({ at: "checking" });
    try {
      await letGo.current;
      const backup = await checkAppRestore(file, signal);
      if (signal.aborted) return;
      if (backup.wallets.length > 0) setStep({ at: "seen", backup });
      else fail("no_accounts"); // made by a person who had begun, but had no wallet yet
    } catch (e) {
      if (signal.aborted) return;
      if (codeOf(e) !== "restarting") return fail(WHY[codeOf(e)] ?? "stopped");
      setStep({ at: "restoring" });
      void follow(signal);
    }
  };

  const apply = async () => {
    const signal = begin();
    setStep({ at: "restoring" });
    try {
      await applyAppRestore();
    } catch (e) {
      if (e instanceof ApiError) return fail(WHY[codeOf(e)] ?? "stopped");
      // The answer was lost, maybe because the server has ended already: ask the next one.
    }
    void follow(signal);
  };

  useEffect(() => {
    if (step?.at === "restoring") void follow(begin());
    return () => task.current?.abort();
    // Only for what the page finds when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // One listener for good: the router hears Back first and draws the page again, and one that is
  // changed then misses it.
  const back = useEffectEvent(() => {
    pushed.current = false;
    if (step) leave();
  });
  useEffect(() => {
    const hear = () => back();
    window.addEventListener("popstate", hear);
    return () => window.removeEventListener("popstate", hear);
  }, []);

  const toStart = () => (pushed.current ? history.back() : leave());
  return { step, check, apply: () => void apply(), toStart };
}

/**
 * The Android app's first page (#1012, drawings 1B and 3A): where the accounts are.
 * Only the phone can be picked until the app can be linked to a server.
 */
export function FirstChoicePage({ outcome }: { outcome?: AppRestore["outcome"] }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const { step, check, apply, toStart } = useRestore(outcome);
  const file = useRef<HTMLInputElement>(null);
  const choose = () => file.current?.click();
  const chosen = (e: ChangeEvent<HTMLInputElement>) => {
    const one = e.target.files?.[0];
    e.target.value = ""; // the same file can be chosen again
    if (one) void check(one);
  };
  const start = useMutation({
    mutationFn: () => startApp(i18n.language),
    onSuccess: async () => {
      // Who is in comes first: the other way round the sign-in page would show.
      await qc.invalidateQueries({ queryKey: ["me"] });
      await qc.invalidateQueries({ queryKey: ["setup-status"] });
    },
  });

  // An ending, and not a kind of file: Android would hide a zip that another app calls something else.
  const input = <input ref={file} type="file" accept=".zip" hidden onChange={chosen} />;
  if (step) {
    return (
      <>
        {input}
        <RestoreStep step={step} choose={choose} apply={apply} toStart={toStart} />
      </>
    );
  }
  return (
    <StartFrame>
      {input}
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
      <div className={classes.buttons}>
        <button
          type="button"
          className={classes.go}
          onClick={() => start.mutate()}
          disabled={start.isPending}
        >
          {t("inApp.continue")}
        </button>
        <button
          type="button"
          className={classes.other}
          onClick={choose}
          disabled={start.isPending || start.isSuccess}
        >
          {t("inApp.restore.have")}
        </button>
      </div>
      <p className={classes.note}>{t("inApp.changeLater")}</p>
    </StartFrame>
  );
}
