import { useTranslation } from "react-i18next";
import { Navigate } from "react-router-dom";

import { LICENCES_URL, SOURCE_URL, useVersion } from "../../aboutLinks";
import { useInApp } from "../../bootQueries";
import { useWallet } from "../../wallet/WalletProvider";
import { AppBackups } from "./AppBackups";
import { AppReminders } from "./AppReminders";
import { SettingRow, SettingsGroup } from "./SettingRow";
import classes from "./Settings.module.css";

/** Settings › App (#1033), only in the Android app: where the accounts are, the reminder, the backups, and what the app is. */
export function AppSection() {
  const { t } = useTranslation();
  const { wallets } = useWallet();
  const version = useVersion();
  if (!useInApp()) return <Navigate to="/settings/home" replace />;
  return (
    <div className={classes.appPage}>
      <SettingsGroup title={t("inApp.where")}>
        <SettingRow
          id="accounts-place"
          title={t("inApp.onThisPhone")}
          description={t("inApp.wallets", { count: wallets.length })}
        />
      </SettingsGroup>
      <AppReminders />
      <AppBackups />
      <SettingsGroup title={t("settings.about")}>
        <SettingRow id="app-version" description={version ?? "…"} />
        <SettingRow id="app-licence" href={LICENCES_URL} />
        <SettingRow id="app-source" href={SOURCE_URL} />
      </SettingsGroup>
    </div>
  );
}
