import { useMediaQuery } from "@mantine/hooks";
import { IconPlus } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Navigate, useNavigate } from "react-router-dom";

import { listApiTokens } from "../../api/client";
import { useAuth, useAuthConfig } from "../../auth/AuthProvider";
import { useInApp } from "../../bootQueries";
import { AccessCodesCard } from "../../components/AccessCodesCard";
import { EntryFieldsCard } from "../../components/EntryFieldsCard";
import { NavLayoutEditor } from "../../components/NavLayoutEditor";
import { OidcSettingsGroup } from "../../components/OidcSettingsGroup";
import { PasskeysCard } from "../../components/PasskeysCard";
import { PasswordCard } from "../../components/PasswordCard";
import { PhonesCard } from "../../components/PhonesCard";
import { usePhoneBar } from "../../components/phoneBarSpec";
import { TwoFactorCard } from "../../components/TwoFactorCard";
import { UpdateStatusCard } from "../../components/updates/UpdateStatusCard";
import { ApiTokensPage } from "../ApiTokensPage";
import { AppBankSync } from "../AppBankSync";
import { HotBackupRow } from "../BackupCard";
import { BankSyncSettings } from "../BankSyncPage";
import { MailSettings } from "../MailSettings";
import { UsersPage } from "../admin/UsersPage";
import { AiSettings } from "./AiSettings";
import { AccountPreferenceRows, AppearanceRows, RegisterTipRows } from "./PreferenceRows";
import { RelatedSettings, SettingRow, SettingsGroup, SettingState } from "./SettingRow";
import { useBankConnections, useMailStatus } from "./statusHooks";

// One component per page of the settings screen (#800). They are thin on
// purpose: the work lives in the rows and forms that were already there, and
// what changes here is only which of them belong together. A form too big for
// a row (the import wizard, the navigation editor, the bank connections) is
// hosted as it is, under a row or on a page of its own.

export { HomeSection } from "./HomeSection";
export { AppSection } from "./AppPage";
// Backups and checks in one place (#959).
export { MaintenanceSection } from "./MaintenancePage";
export {
  WalletBackupSection,
  WalletExportSection,
  WalletImportSection,
  WalletSection,
} from "./WalletPages";
// Where CloudBank reaches the reader, and with what (#685, #688).
export { NotificationChannelSection, NotificationsSection } from "./NotificationsPages";
export { NotificationMoneySection } from "./NotificationMoney";
export { NotificationTimingSection } from "./NotificationTiming";

export function AccountSection() {
  const { t } = useTranslation();
  const config = useAuthConfig().data;
  // Signing in through SSO only (#620), there is no password to change and no
  // second step on top of it: the recovery codes take their place.
  const ssoOnly = config?.passwordLogin === false;
  const app = useInApp();
  const tokens = useQuery({
    queryKey: ["apiTokens"],
    queryFn: listApiTokens,
    enabled: !__DEMO__ && !app,
  });
  const count = tokens.data?.length ?? 0;
  return (
    <>
      <SettingsGroup title={t("preferences.title")}>
        <AccountPreferenceRows />
      </SettingsGroup>
      {!__DEMO__ && !app && (
        <SettingsGroup title={t("settings.signIn")}>
          {ssoOnly ? (
            <AccessCodesCard />
          ) : (
            <>
              <PasswordCard />
              <TwoFactorCard />
              {config?.passkeys && <PasskeysCard />}
            </>
          )}
          <PhonesCard />
          <SettingRow
            id="api-tokens"
            control={
              tokens.isSuccess && (
                <SettingState tone={count > 0 ? "ok" : "off"}>
                  {t("settings.tokensCount", { count })}
                </SettingState>
              )
            }
          />
        </SettingsGroup>
      )}
      <RelatedSettings ids={["notif-inapp", "sso"]} />
    </>
  );
}

export function ApiTokensSection() {
  return (
    <>
      <ApiTokensPage />
      <RelatedSettings ids={["two-factor", "passkeys"]} />
    </>
  );
}

export function PersonalizationSection() {
  const { t } = useTranslation();
  const phone = useMediaQuery("(max-width: 47.99em)", false, { getInitialValueInEffect: false });
  return (
    <>
      <SettingsGroup title={t("settings.appearance")}>
        <AppearanceRows />
      </SettingsGroup>
      {/* A phone has no pointer to rest on a row: no tips to set (#926). */}
      {!phone && (
        <SettingsGroup title={t("settings.registerGroup")}>
          <RegisterTipRows />
        </SettingsGroup>
      )}
      <SettingsGroup title={t("settings.layoutGroup")}>
        <SettingRow id="navigation">
          <NavLayoutEditor />
        </SettingRow>
        <SettingRow id="entry-fields" tour="entry-fields">
          <EntryFieldsCard />
        </SettingRow>
      </SettingsGroup>
      <RelatedSettings ids={["start-screen", "ai-motion"]} />
    </>
  );
}

export function ConnectionsSection() {
  const { t } = useTranslation();
  const phone = useMediaQuery("(max-width: 47.99em)", false, { getInitialValueInEffect: false });
  const navigate = useNavigate();
  const banks = useBankConnections();
  const mail = useMailStatus();
  const app = useInApp();
  // The phone's middle button (#926): Bank sync, with the bank's dialog open.
  usePhoneBar({
    main: app
      ? undefined
      : {
          label: t("banksync.connect"),
          short: t("banksync.connectShort"),
          icon: IconPlus,
          onClick: () => navigate("/settings/connections/bank-sync", { state: { connect: true } }),
        },
  });
  return (
    <>
      <SettingsGroup title={t("settings.connectionsGroup")}>
        <SettingRow
          id="bank-sync"
          control={
            banks.loaded && (
              <SettingState tone={banks.count > 0 ? "ok" : "off"}>
                {t("settings.home.banksLinked", { count: banks.count })}
              </SettingState>
            )
          }
        />
        {!__DEMO__ && !app && (
          <SettingRow
            id="mail"
            control={
              mail.available ? (
                <SettingState tone={mail.review > 0 ? "warn" : mail.mailboxes > 0 ? "ok" : "off"}>
                  {mail.review > 0
                    ? t("settings.home.toReview", { count: mail.review })
                    : t("settings.home.mailboxes", { count: mail.mailboxes })}
                </SettingState>
              ) : (
                // On a phone each row says how it stands beside its chevron (#926).
                phone && <SettingState tone="off">{t("settings.notSetUp")}</SettingState>
              )
            }
          />
        )}
      </SettingsGroup>
      <RelatedSettings ids={["import", "ai-mail", "notif-inapp"]} />
    </>
  );
}

export function BankSyncSection() {
  if (useInApp()) return <AppBankSync />;
  return (
    <>
      <BankSyncSettings />
      <RelatedSettings ids={["mail", "import"]} />
    </>
  );
}

export function MailSection() {
  return (
    <>
      <MailSettings />
      <RelatedSettings ids={["bank-sync", "ai-mail"]} />
    </>
  );
}

export function AiSection() {
  return (
    <>
      <AiSettings />
      <RelatedSettings ids={["mail", "notif-inapp"]} />
    </>
  );
}

/** Administration (#800): only an administrator has it. */
function useAdmin() {
  return !!useAuth().user?.isAdmin;
}

export function AdminSection() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const admin = useAdmin();
  // The phone's middle button (#926): People, with Add user open.
  usePhoneBar({
    main: {
      label: t("admin.create"),
      short: t("admin.createShort"),
      icon: IconPlus,
      onClick: () => navigate("/settings/admin/people", { state: { create: true } }),
    },
  });
  if (!admin) return <Navigate to="/settings/home" replace />;
  return (
    <>
      <SettingsGroup title={t("settings.adminAccess")}>
        <SettingRow id="people" />
        {!__DEMO__ && <OidcSettingsGroup />}
      </SettingsGroup>
      <SettingsGroup title={t("settings.adminServer")}>
        {/* Never in the demo (#582). */}
        {!__DEMO__ && <UpdateStatusCard />}
        <HotBackupRow />
      </SettingsGroup>
      <RelatedSettings ids={["db-schedule", "backup", "api-tokens"]} />
    </>
  );
}

export function PeopleSection() {
  if (!useAdmin()) return <Navigate to="/settings/home" replace />;
  return (
    <>
      <UsersPage />
      <RelatedSettings ids={["sso", "database"]} />
    </>
  );
}
