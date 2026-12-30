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
  checkGoogleCopy,
  discardAppRestore,
  getAppRestore,
} from "../api/appRestore";
import { startApp } from "../api/client";
import { ApiError } from "../api/core";
import { ErrorMessage } from "../components/ErrorMessage";
import { changeBackup, inShell, watchBackup } from "../saveFile";
import classes from "./FirstChoicePage.module.css";
import { CreateWalletPage } from "./CreateWalletPage";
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
/** Set once the person has left what Google has brought. The next start of the app may offer it again. */
const LEFT = "cb-google-left";

/** A file that is let go goes before the next one comes, or it would take that one along. */
let letGo: Promise<unknown> = Promise.resolve();

const codeOf = (e: unknown) => (e instanceof ApiError ? e.code : undefined) ?? "";

/**
 * From a file to the accounts in it (#1043), and what of that is on the screen.
 * Null while the person has not chosen a file. The server keeps the outcome, so
 * a page or an app that was closed half way goes on from there.
 */
function useRestore(outcome?: AppRestore["outcome"]) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [step, setStep] = useState<Step | null>(
    outcome === "waiting"
      ? { at: "restoring" }
      : outcome === "undone"
        ? { at: "failed", why: "undone" }
        : null,
  );
  // Whether the backup is the one that Google has brought. Undefined until the app has said if there is one.
  const [google, setGoogle] = useState(inShell() ? undefined : false);
  const task = useRef<AbortController>(undefined);
  // The app sends that one by itself, and nothing stops it: what comes next has to wait.
  const looking = useRef<Promise<unknown>>(undefined);
  // Whether the phone's Back leads to the page from before the steps, and not out of the app.
  const pushed = useRef(false);

  const begin = () => {
    task.current?.abort();
    task.current = new AbortController();
    return task.current.signal;
  };
  // While a restore waits, App shows only this page, whoever the next server says is in.
  const tellApp = (now: AppRestore["outcome"]) =>
    qc.setQueryData<AppRestore>(["app-restore"], { outcome: now, retype: [] });
  const fail = (why: Why) => setStep({ at: "failed", why });
  const leave = () => {
    if (step?.at === "restoring") return; // nothing stops it any more
    begin();
    const discard = () => discardAppRestore().catch(() => {}); // the next start of the server does it
    letGo = looking.current ? looking.current.then(discard) : discard();
    looking.current = undefined;
    if (google) {
      sessionStorage.setItem(LEFT, "1"); // the page may open again before the file is in the folder
      changeBackup("aside");
    }
    setGoogle(false);
    setStep(null);
    tellApp("none");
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

  /** Without a file it is what Google has brought. Then Back leaves the app: the next start offers it again. */
  const check = async (file?: File) => {
    const signal = begin();
    if (file && !pushed.current) {
      pushed.current = true;
      void navigate("/setup");
    }
    setGoogle(!file);
    if (file && file.size > MOST) return fail("damaged");
    setStep({ at: "checking" });
    try {
      await Promise.all([letGo, looking.current]);
      if (signal.aborted) return;
      const answer = file ? checkAppRestore(file, signal) : checkGoogleCopy();
      if (!file) looking.current = answer.catch(() => {});
      const backup = await answer;
      if (signal.aborted) return;
      setStep({ at: "seen", backup });
    } catch (e) {
      if (signal.aborted) return;
      if (codeOf(e) !== "restarting") return fail(WHY[codeOf(e)] ?? "stopped");
      setStep({ at: "restoring" });
      tellApp("waiting");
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
    tellApp("waiting");
    void follow(signal);
  };

  useEffect(() => {
    if (step?.at === "restoring") void follow(begin());
    return () => task.current?.abort();
    // Only for what the page finds when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const hearOfGoogle = useEffectEvent((brought: boolean) => {
    if (google !== undefined) return;
    // After a restore that was undone the person sees that first.
    if (brought && !step) void check();
    else setGoogle(brought);
  });
  useEffect(
    () => watchBackup(({ brought }) => hearOfGoogle(brought && !sessionStorage.getItem(LEFT))),
    [],
  );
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
  return { step, google, check, apply: () => void apply(), toStart };
}

/**
 * The Android app before it has any accounts: where they are to be, then, with someone in, the
 * first wallet. From both a backup can come back (#1043).
 */
export function FirstChoicePage({
  outcome,
  signedIn = false,
}: {
  outcome?: AppRestore["outcome"];
  signedIn?: boolean;
}) {
  const { step, google, check, apply, toStart } = useRestore(outcome);
  const file = useRef<HTMLInputElement>(null);
  const choose = () => file.current?.click();
  const chosen = (e: ChangeEvent<HTMLInputElement>) => {
    const one = e.target.files?.[0];
    e.target.value = ""; // the same file can be chosen again
    if (one) void check(one);
  };
  return (
    <>
      {/* An ending, and not a kind of file: Android would hide a zip that another app calls something else. */}
      <input ref={file} type="file" accept=".zip" hidden onChange={chosen} />
      {step ? (
        <RestoreStep
          step={step}
          google={google}
          choose={choose}
          again={google ? () => void check() : choose}
          apply={apply}
          toStart={toStart}
        />
      ) : google === undefined ? null : signedIn ? (
        <CreateWalletPage firstRun restore={choose} />
      ) : (
        <Choice restore={choose} />
      )}
    </>
  );
}

/**
 * Where the accounts are (#1012, drawings 1B and 3A). Only the phone can be picked until the app
 * can be linked to a server.
 */
function Choice({ restore }: { restore: () => void }) {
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
    <StartFrame>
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
          onClick={restore}
          disabled={start.isPending || start.isSuccess}
        >
          {t("inApp.restore.have")}
        </button>
      </div>
      <p className={classes.note}>{t("inApp.changeLater")}</p>
    </StartFrame>
  );
}
