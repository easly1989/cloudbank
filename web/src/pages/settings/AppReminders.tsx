import { Button, Switch } from "@mantine/core";
import { useTranslation } from "react-i18next";

import { seenReminders } from "../../api/appReminders";
import { listNotifications } from "../../api/client";
import { notifyError } from "../../notifyError";
import { changeReminders, watchReminders } from "../../saveFile";
import { SettingRow, SettingsGroup } from "./SettingRow";
import { usePhoneState } from "./usePhoneState";

async function turn(on: boolean, wasOn: boolean) {
  // What the bell has by now is no news for the first morning.
  if (on && !wasOn)
    try {
      const { items } = await listNotifications();
      await seenReminders(items[0]?.id ?? 0);
    } catch (err) {
      return notifyError(err);
    }
  changeReminders(on ? "on" : "off");
}

/** The morning reminder of Settings › App (drawings 5A to 5D). Not in a browser. */
export function AppReminders() {
  const { t } = useTranslation();
  const reminders = usePhoneState(watchReminders, changeReminders);
  if (!reminders) return null;
  const { on, asking, today } = reminders;
  const blocked = on && !asking && reminders.blocked;
  return (
    <SettingsGroup title={t("inApp.reminders.group")}>
      <SettingRow
        id="reminders"
        description={
          <div role="status">
            {blocked ? (
              <>
                <div data-tone="warn">{t("inApp.reminders.blocked")}</div>
                <div>{t("inApp.reminders.allow")}</div>
              </>
            ) : !on || asking ? (
              <div>{t("inApp.reminders.hint")}</div>
            ) : (
              <div>{t(today ? "inApp.reminders.today" : "inApp.reminders.tomorrow")}</div>
            )}
          </div>
        }
        control={
          <Switch
            size="md"
            aria-label={t("inApp.reminders.title")}
            checked={on && !blocked}
            // While the phone blocks it, this says "off" and a press asks the phone once more.
            onChange={(e) => void turn(e.currentTarget.checked, on)}
          />
        }
        open
      >
        {blocked && (
          <Button size="md" fullWidth onClick={() => changeReminders("settings")}>
            {t("inApp.reminders.openSettings")}
          </Button>
        )}
      </SettingRow>
    </SettingsGroup>
  );
}
