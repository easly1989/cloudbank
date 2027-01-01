import { IconAlertTriangle, IconCircleCheck, IconFile } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { AI_SETTINGS_KEY, aiReady, getAISettings } from "../api/ai";
import { type AppBackup, type AppRestore } from "../api/appRestore";
import { useStoredLook } from "../auth/useStoredLook";
import { fileSize } from "../fileSize";
import { openStore, type PhoneBackup, watchBackup } from "../saveFile";
import classes from "./FirstChoicePage.module.css";
import { useAiSave } from "./settings/settingsSaves";

/** Why there is no restore: each has a page of its own. */
export type Why =
  | "damaged"
  | "newer"
  | "no_accounts"
  | "not_phone"
  | "disk_full"
  | "stopped"
  | "nothing_checked"
  | "in_use"
  | "undone";

export type Step =
  { at: "checking" | "restoring" } | { at: "seen"; backup: AppBackup } | { at: "failed"; why: Why };

/** The first pages of the app: CloudBank's name on top, the buttons at the bottom. */
export function StartFrame({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <main className={classes.start}>
      <div className={classes.brand}>
        <svg width="30" height="30" viewBox="0 0 24 24" aria-hidden>
          <path d="M7 18a4.6 4.4 0 0 1 0-9 5 4.5 0 0 1 11 2h1a3.5 3.5 0 0 1 0 7H7" />
        </svg>
        {t("app.name")}
      </div>
      {children}
    </main>
  );
}

// A page that takes the place of another tells a screen reader so.
function Title({ children }: { children: ReactNode }) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <h1 ref={title} tabIndex={-1} className={classes.title}>
      {children}
    </h1>
  );
}

const number = (lang: string, n: number) =>
  new Intl.NumberFormat(lang, { useGrouping: true }).format(n);

/** A day of the accounts, which has no time zone. The year only when it is another. */
function civilDay(lang: string, date: string) {
  const day = new Date(`${date}T00:00`);
  if (Number.isNaN(day.getTime())) return date; // a file made by hand
  const year = day.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return new Intl.DateTimeFormat(lang, { day: "numeric", month: "long", year }).format(day);
}

/** What the file has in it (drawing 3D, and 3H for the one that Google has brought). */
function Seen({ backup, google }: { backup: AppBackup; google?: boolean }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const made = new Date(backup.createdAt);
  const last = backup.lastTransaction;
  const facts: [string, string][] = backup.wallets.map((w) => [
    w.title,
    t("inApp.restore.transactions", { count: w.transactions, n: number(lang, w.transactions) }),
  ]);
  if (last) {
    const what = [civilDay(lang, last.date), last.payee || last.memo];
    facts.push([t("inApp.restore.last"), what.filter(Boolean).join(", ")]);
  }
  facts.push([t("inApp.restore.attachments"), number(lang, backup.attachments)]);
  return (
    <>
      <Title>{t(google ? "inApp.restore.google.found" : "inApp.restore.right")}</Title>
      {google && (
        <p className={`${classes.lead} ${classes.under}`}>{t("inApp.restore.google.by")}</p>
      )}
      <div className={classes.card}>
        <div className={classes.file}>
          <IconFile size={22} stroke={1.6} aria-hidden />
          <div>
            <strong>
              {t("inApp.restore.of", {
                day: new Intl.DateTimeFormat(lang, { dateStyle: "long" }).format(made),
              })}
            </strong>
            <span>
              {t("inApp.restore.at", {
                time: new Intl.DateTimeFormat(lang, { timeStyle: "short" }).format(made),
                size: fileSize(lang, backup.size),
              })}
            </span>
          </div>
        </div>
        <dl className={classes.facts}>
          {facts.map(([name, value], i) => (
            <div key={i}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <p className={classes.note}>
        {t(google ? "inApp.restore.google.aside" : "inApp.restore.good")}
      </p>
      {backup.missingAttachments > 0 && (
        <p className={classes.note}>
          {t("inApp.restore.missing", { count: backup.missingAttachments })}
        </p>
      )}
    </>
  );
}

/** The way from a backup file to its accounts (#1043). The page above says what each button does. */
export function RestoreStep(props: {
  step: Step;
  /** The backup is the one that Google has brought, not a file that the person has chosen. */
  google?: boolean;
  choose: () => void;
  /** Looks at the same backup once more. */
  again: () => void;
  apply: () => void;
  toStart: () => void;
}) {
  const { t } = useTranslation();
  const { step, google, choose, again, apply, toStart } = props;
  const button = (first: boolean, words: string, press: () => void) => (
    <button type="button" className={first ? classes.go : classes.other} onClick={press}>
      {words}
    </button>
  );
  const start = button(
    false,
    t(google ? "inApp.restore.google.scratch" : "inApp.restore.toStart"),
    toStart,
  );
  let body: ReactNode;
  let buttons: ReactNode = null;
  if (step.at === "seen") {
    body = <Seen backup={step.backup} google={google} />;
    buttons = (
      <>
        {button(true, t("inApp.restore.take"), apply)}
        {google ? start : button(false, t("inApp.restore.chooseOther"), choose)}
      </>
    );
  } else if (step.at === "failed") {
    // Of Google's file nobody can choose another copy: it is the same one that is looked at again.
    const why = google && step.why === "nothing_checked" ? "stopped" : step.why;
    const same =
      why === "disk_full" ||
      why === "stopped" ||
      why === "nothing_checked" ||
      (google && why === "undone");
    body = (
      <>
        <IconAlertTriangle className={classes.bad} size={44} stroke={1.6} aria-hidden />
        <Title>{t(`inApp.restore.why.${why}.title`)}</Title>
        <p className={classes.lead}>
          {t(
            google && (why === "newer" || why === "disk_full" || why === "stopped")
              ? `inApp.restore.google.${why}`
              : `inApp.restore.why.${why}.body`,
          )}
        </p>
        <p className={classes.note}>{t("inApp.restore.unchanged")}</p>
        {google && <p className={classes.note}>{t("inApp.restore.google.aside")}</p>}
      </>
    );
    const other = t(
      !same
        ? "inApp.restore.chooseOther"
        : google
          ? "inApp.backups.again"
          : "inApp.restore.chooseAgain",
    );
    if (why === "in_use") {
      // The first page was not true: a new one asks what is here.
      buttons = button(true, t("inApp.restore.open"), () => location.replace("/"));
    } else if (why === "newer") {
      buttons = (
        <>
          {button(true, t("inApp.restore.update"), openStore)}
          {google ? start : button(false, other, choose)}
        </>
      );
    } else {
      buttons = (
        <>
          {button(true, other, same ? again : choose)}
          {start}
        </>
      );
    }
  } else {
    body = (
      <>
        <Title>{t(`inApp.restore.${step.at}`)}</Title>
        <p className={classes.lead}>{t("inApp.restore.takes")}</p>
        <div
          role="progressbar"
          aria-label={t(`inApp.restore.${step.at}`)}
          className={classes.working}
        />
      </>
    );
    if (step.at === "checking") buttons = start;
  }
  return (
    <StartFrame key={step.at === "failed" ? step.why : step.at}>
      {body}
      <div className={classes.space} />
      {buttons && <div className={classes.buttons}>{buttons}</div>}
    </StartFrame>
  );
}

/**
 * A restore turns the AI off: the address it sends to comes from the file, and may be somebody
 * else's (#1060, drawings 7A1 and 7A2). Without its key it cannot be turned on here.
 */
function AiBack({ address, retype }: { address: string; retype: boolean }) {
  const { t } = useTranslation();
  const settings = useQuery({
    queryKey: AI_SETTINGS_KEY,
    queryFn: getAISettings,
    throwOnError: false, // the button then says that it did not work
  });
  const save = useAiSave();
  // A save changes the settings in the cache before the server has answered: only its word counts.
  const said = save.data ?? (save.isPending || settings.isError ? undefined : settings.data);
  const on = aiReady(said);
  const noKey = retype || settings.data?.hasKey === false;
  const busy = settings.isLoading || save.isPending;
  const title = useRef<HTMLHeadingElement>(null);
  // The button goes away with the focus on it.
  useEffect(() => {
    if (save.isSuccess && on) title.current?.focus();
  }, [save.isSuccess, on]);
  const turnOn = async () => {
    if (busy) return;
    if (!settings.data) await settings.refetch();
    save.mutate(() => ({ enabled: true }));
  };
  return (
    <>
      <div className={`${classes.card} ${classes.ai}`}>
        <div>
          <h2 ref={title} tabIndex={-1} className={on ? classes.good : undefined}>
            {t(on ? "inApp.restore.aiBack.on" : "inApp.restore.aiBack.off")}
          </h2>
          <p>{t(on ? "inApp.restore.aiBack.sendsNow" : "inApp.restore.aiBack.sends")}</p>
          <code>{address}</code>
          <p>{t(on ? "inApp.restore.aiBack.change" : "inApp.restore.aiBack.only")}</p>
        </div>
        {!on && !noKey && (
          // Not disabled, which would take the focus away.
          <button type="button" className={classes.other} aria-disabled={busy} onClick={turnOn}>
            {t("inApp.restore.aiBack.turnOn")}
          </button>
        )}
        {!on && (save.isError || save.isSuccess) && (
          <p role="alert" className={classes.failed}>
            {t("inApp.restore.aiBack.failed")}
          </p>
        )}
      </div>
      {noKey && <p className={classes.note}>{t("inApp.restore.ai")}</p>}
    </>
  );
}

/** The accounts are back (drawing 3E). It stays until the person goes on, also when the app was closed meanwhile. */
export function RestoredPage({ restore, open }: { restore: AppRestore; open: () => void }) {
  const { t, i18n } = useTranslation();
  const [backup, setBackup] = useState<PhoneBackup>();
  useEffect(() => watchBackup(setBackup), []);
  useStoredLook();
  const lang = i18n.language;
  const { restored } = restore;
  const count = restored?.wallets.reduce((sum, w) => sum + w.transactions, 0) ?? 0;
  const found = restored && {
    wallets: t("inApp.wallets", { count: restored.wallets.length }),
    transactions: t("inApp.restore.transactions", { count, n: number(lang, count) }),
  };
  const last = restored?.lastTransaction;
  const retype = restore.retype.includes("ai");
  return (
    <StartFrame>
      <IconCircleCheck className={classes.good} size={44} stroke={1.6} aria-hidden />
      <Title>{t("inApp.restore.back")}</Title>
      <p className={classes.lead}>
        {found &&
          (last
            ? t("inApp.restore.foundUntil", { ...found, day: civilDay(lang, last.date) })
            : t("inApp.restore.found", found))}{" "}
        {backup?.on !== false && t("inApp.restore.backupOn")}
      </p>
      {restored?.aiAddress ? (
        <AiBack address={restored.aiAddress} retype={retype} />
      ) : (
        retype && <p className={classes.note}>{t("inApp.restore.ai")}</p>
      )}
      <div className={classes.space} />
      <button type="button" className={classes.go} onClick={open}>
        {t("inApp.restore.open")}
      </button>
    </StartFrame>
  );
}
