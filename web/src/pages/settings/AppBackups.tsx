import { Button, Switch } from "@mantine/core";
import { IconFileUpload } from "@tabler/icons-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { localDay } from "../../dates";
import { fileSize } from "../../fileSize";
import { changeBackup, watchBackup, type PhoneBackup } from "../../saveFile";
import { SettingRow, SettingsGroup } from "./SettingRow";
import classes from "./Settings.module.css";

/** After this many days it is time to send another copy. */
const SEND_AGAIN_DAYS = 30;

function useBackup() {
  const [backup, setBackup] = useState<PhoneBackup>();
  useEffect(() => watchBackup(setBackup), []);
  // Behind another app the page may have missed something, and "today" may be over.
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === "visible") changeBackup("state");
    };
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);
  return backup;
}

/** The person's own days, not periods of 24 hours: yesterday evening is one day ago. */
const daysSince = (ms: number) =>
  Math.round(
    (Date.parse(localDay(new Date().toISOString())) -
      Date.parse(localDay(new Date(ms).toISOString()))) /
      86_400_000,
  );

/** Backups that Android has put back and that could not go to Download/CloudBank (drawing 6A). */
function StuckBackups({ backup, day }: { backup: PhoneBackup; day: (ms: number) => string }) {
  const { t, i18n } = useTranslation();
  // The app answers with a new state, also when it did not work again.
  const [tried, setTried] = useState<PhoneBackup>();
  const again = useRef<HTMLButtonElement>(null);
  const pressed = useRef(false);
  // The button was off meanwhile, or is gone with the notice: the focus would be nowhere.
  useEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    (again.current ?? document.querySelector<HTMLElement>("#auto-backup [role=switch]"))?.focus();
  }, [backup]);
  const { stuck } = backup;
  if (stuck.length === 0) return null;
  return (
    <SettingsGroup title={t("inApp.backups.stuck.title")}>
      {stuck.map(({ at, needs, full }, i) => (
        <SettingRow
          key={at}
          id={`stuck-${at}`}
          icon={IconFileUpload}
          title={t("inApp.restore.of", { day: day(at) })}
          description={
            <div role="status">
              <div data-tone="error">
                {full
                  ? t("inApp.backups.stuck.full", { size: fileSize(i18n.language, needs) })
                  : t("inApp.backups.stuck.failed")}
              </div>
              <div>{t("inApp.backups.stuck.kept")}</div>
            </div>
          }
          open
        >
          {i === stuck.length - 1 && (
            <Button
              ref={again}
              size="md"
              loading={tried === backup}
              onClick={() => {
                pressed.current = true;
                setTried(backup);
                changeBackup("aside");
              }}
            >
              {t("inApp.backups.again")}
            </Button>
          )}
        </SettingRow>
      ))}
    </SettingsGroup>
  );
}

/** The backups of Settings › App: the file on the phone, and the copy away from it. Not in a browser. */
export function AppBackups() {
  const { t, i18n } = useTranslation();
  const backup = useBackup();
  if (!backup) return null;
  const {
    on,
    running,
    last,
    sent,
    missing,
    trouble,
    nobody,
    google,
    folder = "CloudBank",
  } = backup;

  const format = (ms: number, parts: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(i18n.language, parts).format(new Date(ms));
  const day = (ms: number) => {
    const sameYear = new Date(ms).getFullYear() === new Date().getFullYear();
    return format(ms, { day: "numeric", month: "long", year: sameYear ? undefined : "numeric" });
  };
  const when = (ms: number) => {
    const time = format(ms, { hour: "2-digit", minute: "2-digit" });
    return daysSince(ms) === 0 ? t("inApp.backups.todayAt", { time }) : `${day(ms)}, ${time}`;
  };

  // A folder that cannot be used is what to change. Everything else may work the next time.
  const noFolder = trouble === "gone" || trouble === "access" || trouble === "card";
  const good = last
    ? t("inApp.backups.lastGood", { when: when(last) })
    : t("inApp.backups.noBackup");
  let lines: ReactNode;
  if (running) lines = <div>{t("inApp.backups.backingUp")}</div>;
  else if (trouble || !on)
    lines = (
      <>
        {trouble ? (
          <div data-tone="error">{t(`inApp.backups.trouble.${trouble}`)}</div>
        ) : (
          <div>{t("inApp.backups.backupOff")}</div>
        )}
        <div>{good}</div>
      </>
    );
  else if (last) lines = <div>{t("inApp.backups.lastBackup", { when: when(last) })}</div>;
  else lines = <div>{t("inApp.backups.firstBackup")}</div>;

  const days = sent ? daysSince(sent) : null;
  const late = days !== null && days >= SEND_AGAIN_DAYS;
  // Nothing leaves the phone by itself, and the person has not asked for that.
  const left = google === "noLock" || google === "tooLarge";
  let sentLine;
  if (days === null) sentLine = t("inApp.backups.sentNever");
  else if (late) sentLine = t("inApp.backups.sentLongAgo", { count: days });
  else if (days < 1) sentLine = t("inApp.backups.sentToday");
  else sentLine = t("inApp.backups.sentDays", { count: days });

  return (
    <>
      <StuckBackups backup={backup} day={day} />
      <SettingsGroup title={t("inApp.backups.autoBackup")}>
        <SettingRow
          id="auto-backup"
          title={t("inApp.backups.everyDay", { folder })}
          description={
            <div role="status">
              {lines}
              {missing > 0 && !running && (
                <div data-tone="warn">{t("inApp.backups.missing", { count: missing })}</div>
              )}
            </div>
          }
          control={
            <Switch
              size="md"
              aria-label={t("inApp.backups.autoBackup")}
              checked={on}
              onChange={(e) => changeBackup(e.currentTarget.checked ? "on" : "off")}
            />
          }
          open
        >
          <div className={classes.two}>
            <Button
              size="md"
              variant={trouble || !last ? "filled" : "outline"}
              disabled={running && !noFolder}
              onClick={() => changeBackup(noFolder ? "folder" : "now")}
            >
              {noFolder
                ? t("inApp.backups.chooseFolder")
                : trouble
                  ? t("inApp.backups.again")
                  : t("inApp.backups.backUp")}
            </Button>
            {/* Never disabled: the folder in use may be one that does not answer. */}
            <Button
              size="md"
              variant="outline"
              onClick={() => changeBackup(noFolder ? "usual" : "folder")}
            >
              {noFolder ? t("inApp.backups.useUsual") : t("inApp.backups.changeFolder")}
            </Button>
          </div>
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title={t("inApp.backups.ifLost")}>
        <SettingRow
          id="google-copy"
          description={
            <div role="status">
              <div data-tone={left ? "warn" : undefined}>
                {t(`inApp.backups.google.${google}`, {
                  size: fileSize(i18n.language, backup.size),
                })}
              </div>
              {google !== "on" && <div>{t("inApp.backups.google.old")}</div>}
            </div>
          }
        />
        <SettingRow
          id="sent-copy"
          description={
            <div role="status">
              <div data-tone={late ? "warn" : undefined}>{sentLine}</div>
              {nobody && <div data-tone="error">{t("inApp.backups.nobodyTakes")}</div>}
            </div>
          }
          open
        >
          <Button
            size="md"
            variant={late || left ? "filled" : "outline"}
            disabled={running}
            onClick={() => changeBackup("send")}
          >
            {t("inApp.backups.sendCopy")}
          </Button>
        </SettingRow>
        <p className={classes.note}>{t("inApp.backups.whoHasFile")}</p>
      </SettingsGroup>
    </>
  );
}
