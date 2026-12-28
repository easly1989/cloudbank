import { Anchor, Button, Text } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import {
  IconBook,
  IconBrandGithub,
  IconBuildingBank,
  IconChevronRight,
  IconCoffee,
  IconDatabase,
  IconDownload,
  IconHome,
  IconInfoCircle,
  IconLicense,
  IconMail,
  IconRefresh,
  IconShieldLock,
  IconApi,
  type Icon,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import {
  API_DOCS_URL,
  DONATE_URL,
  GUIDE_URL,
  HOMEBANK_URL,
  SOURCE_URL,
  useVersion,
} from "../../aboutLinks";
import { checkIntegrity, downloadWalletBackup, listPasskeys } from "../../api/client";
import { useAuth, useAuthConfig } from "../../auth/AuthProvider";
import { sinceNow } from "../../bankSyncNotice";
import { useInApp } from "../../bootQueries";
import { useUpdateStatus } from "../../components/updates/updateModel";
import { notifyError } from "../../notifyError";
import { useWallet } from "../../wallet/WalletProvider";
import { backupAgeDays, backupAgeText, backupStale, recordBackup } from "./backupAge";
import { SettingRow, SettingsGroup, SettingState } from "./SettingRow";
import { useBankConnections, useMailStatus } from "./statusHooks";
import classes from "./Settings.module.css";

/** A status tile: a title, a few lines of label and value, and where to go. */
function Tile({
  title,
  lines,
  to,
  action,
  testId,
}: {
  title: ReactNode;
  lines: [string, ReactNode][];
  to: string;
  action: string;
  testId?: string;
}) {
  return (
    <div className={classes.tile}>
      <h2 className={classes.tileTitle} data-testid={testId}>
        {title}
      </h2>
      {lines.map(([k, v]) => (
        <div key={k} className={classes.line}>
          <Text span fz={14} c="dimmed">
            {k}
          </Text>
          <Text span fz={14} ta="end">
            {v}
          </Text>
        </div>
      ))}
      <Anchor component={Link} to={to} fz={14} className={classes.tileAction}>
        {action}
        <IconChevronRight size={14} aria-hidden />
      </Anchor>
    </div>
  );
}

/** A phone's tile (#926): the whole card is the link, one line says how it stands. */
function PhoneTile({
  icon: TileIcon,
  title,
  parts,
  to,
}: {
  icon: Icon;
  title: string;
  /** The line's parts, joined by a dot; only a part that needs you is amber. */
  parts: (readonly [text: string, warn: boolean] | false)[];
  to: string;
}) {
  const shown = parts.filter((p) => p !== false);
  return (
    <Link to={to} className={classes.phoneTile}>
      <TileIcon size={20} stroke={1.75} aria-hidden />
      <span className={classes.phoneTileTitle}>{title}</span>
      <span className={classes.phoneTileLine}>
        {shown.map(([text, warn], i) => (
          <span key={text} data-tone={warn ? "warn" : undefined}>
            {i > 0 && " · "}
            {text}
          </span>
        ))}
      </span>
    </Link>
  );
}

/**
 * Settings › Home (#800): how security, the connections and the data stand,
 * what is worth doing now, and what this installation is. The last part was
 * About (#513), and stays for everyone: the AGPL wants the source in reach of
 * whoever uses the app, footer or no footer.
 */
export function HomeSection() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const { user } = useAuth();
  const config = useAuthConfig().data;
  const { currentWallet } = useWallet();
  const walletId = currentWallet?.id ?? 0;
  const version = useVersion();
  const phone = useMediaQuery("(max-width: 47.99em)", false, { getInitialValueInEffect: false });
  const ssoOnly = config?.passwordLogin === false;
  const app = useInApp();
  // Nobody signs in to the app, so it has nothing to secure.
  const signsIn = !app && !ssoOnly;
  const showPasskeys = !__DEMO__ && !app && !!config?.passkeys;
  const passkeys = useQuery({
    queryKey: ["passkeys"],
    queryFn: listPasskeys,
    enabled: showPasskeys,
  });
  const banks = useBankConnections();
  const mail = useMailStatus();
  const integrity = useQuery({
    queryKey: ["integrity", walletId],
    queryFn: () => checkIntegrity(walletId),
    enabled: walletId > 0,
    staleTime: 5 * 60_000,
  });
  const updates = useUpdateStatus();
  const days = backupAgeDays(user, walletId);

  const backup = useMutation({
    mutationFn: () => downloadWalletBackup(walletId),
    onSuccess: (saved) => void (saved && recordBackup(qc, walletId)),
    onError: notifyError,
  });

  const twoFactor = user?.twoFactorEnabled ?? false;
  // An issue whose rows are all set aside (#958) is not one.
  const issues = integrity.data?.issues.filter((i) => i.count > 0).length ?? 0;
  const st = updates.data;

  const security: [string, ReactNode][] = [];
  if (signsIn) {
    security.push([
      t("twofa.title"),
      <SettingState key="2fa" tone={twoFactor ? "ok" : "warn"}>
        {twoFactor ? t("twofa.on") : t("twofa.off")}
      </SettingState>,
    ]);
  }
  if (showPasskeys && passkeys.data) {
    const n = passkeys.data.length;
    security.push([
      t("passkeys.title"),
      <SettingState key="pk" tone={n > 0 ? "ok" : "off"}>
        {n}
      </SettingState>,
    ]);
  }

  const links: [string, string, Icon, string][] = [
    [t("app.guide"), t("about.guideHint"), IconBook, GUIDE_URL],
    [t("about.source"), "github.com/easly1989/cloudbank", IconBrandGithub, SOURCE_URL],
    [t("app.apiDocs"), t("about.apiDocsHint"), IconApi, API_DOCS_URL],
    [t("about.support"), t("about.supportHint"), IconCoffee, DONATE_URL],
    ["HomeBank", t("about.homebankHint"), IconHome, HOMEBANK_URL],
  ].filter(
    // The Play Store has its own rules on payments, and a phone has no API to read about.
    ([, , , href]) => !app || (href !== API_DOCS_URL && href !== DONATE_URL),
  ) as [string, string, Icon, string][];

  const stale = backupStale(days);
  const showTwoFactor = !__DEMO__ && signsIn && !twoFactor;
  const checking = !!st && st.enabled && st.allowed && st.channel !== "";
  const updateTone = !st
    ? "off"
    : st.available
      ? "warn"
      : st.error
        ? "error"
        : checking
          ? "ok"
          : "off";
  const updateText = !st
    ? ""
    : st.available
      ? t("settings.home.updateOut")
      : st.error
        ? t("updates.noAnswer")
        : checking
          ? t("settings.home.upToDate")
          : t("settings.home.notChecked");

  const tiles = phone ? (
    // A phone (#926, the #824 mockup): four tiles two by two, each one line.
    <div className={classes.tiles}>
      {!__DEMO__ && signsIn && (
        <PhoneTile
          icon={IconShieldLock}
          title={t("settings.home.security")}
          parts={[
            [
              t(twoFactor ? "settings.home.tileTwoFactorOn" : "settings.home.tileTwoFactorOff"),
              !twoFactor,
            ],
          ]}
          to="/settings/account#two-factor"
        />
      )}
      {!app && (
        <PhoneTile
          icon={IconBuildingBank}
          title={t("settings.home.banks")}
          parts={[
            [t("settings.home.banksLinked", { count: banks.count }), false],
            mail.available &&
              mail.review > 0 && [t("settings.home.toReview", { count: mail.review }), true],
          ]}
          to="/settings/connections"
        />
      )}
      <PhoneTile
        icon={IconDatabase}
        title={t("settings.home.data")}
        parts={[
          // How old the backup is; Recommended asks for a new one when it is due.
          [t("settings.home.tileBackup", { when: backupAgeText(t, days) }), false],
          issues > 0 && [t("settings.home.issues", { count: issues }), true],
        ]}
        to="/settings/wallet"
      />
      {st && !__DEMO__ ? (
        <PhoneTile
          icon={IconRefresh}
          title={t("settings.row.updates")}
          parts={[[updateText, updateTone === "warn" || updateTone === "error"]]}
          to="/settings/admin#updates"
        />
      ) : (
        // In the app it would stand right above the list it leads to, which has the version.
        !app && (
          <PhoneTile
            icon={IconInfoCircle}
            title={t("settings.about")}
            parts={[[`${t("app.name")} ${version ?? "…"}`, false]]}
            to="/settings/home#about"
          />
        )
      )}
    </div>
  ) : (
    <div className={classes.tiles}>
      {!__DEMO__ && security.length > 0 && (
        <Tile
          title={t("settings.home.security")}
          lines={security}
          to="/settings/account#password"
          action={t("settings.sections.account")}
        />
      )}
      {!app && (
        <Tile
          title={t("settings.sections.connections")}
          lines={[
            [
              t("settings.home.banks"),
              <SettingState key="b" tone={banks.count > 0 ? "ok" : "off"}>
                {t("settings.home.banksLinked", { count: banks.count })}
              </SettingState>,
            ],
            [t("settings.home.lastSync"), banks.last ? sinceNow(banks.last, i18n.language) : "—"],
            ...(mail.available
              ? ([
                  [
                    t("mail.title"),
                    <SettingState key="m" tone={mail.review > 0 ? "warn" : "ok"}>
                      {mail.review > 0
                        ? t("settings.home.toReview", { count: mail.review })
                        : t("settings.home.mailboxes", { count: mail.mailboxes })}
                    </SettingState>,
                  ],
                ] as [string, ReactNode][])
              : []),
          ]}
          to="/settings/connections"
          action={t("settings.sections.connections")}
        />
      )}
      <Tile
        title={t("settings.home.data")}
        lines={[
          [
            t("settings.home.lastBackup"),
            <SettingState key="b" tone={stale ? "warn" : "ok"}>
              {backupAgeText(t, days)}
            </SettingState>,
          ],
          [
            t("integrity.title"),
            integrity.data ? (
              <SettingState key="i" tone={issues > 0 ? "warn" : "ok"}>
                {issues > 0 ? t("settings.home.issues", { count: issues }) : t("settings.home.ok")}
              </SettingState>
            ) : (
              "…"
            ),
          ],
        ]}
        to="/settings/wallet"
        action={t("settings.wallet")}
      />
      <Tile
        title={t("settings.about")}
        testId="about-version"
        lines={[
          [t("app.name"), version ?? "…"],
          ...(st && !__DEMO__
            ? ([
                [
                  t("settings.row.updates"),
                  <SettingState key="u" tone={updateTone}>
                    {updateText}
                  </SettingState>,
                ],
              ] as [string, ReactNode][])
            : []),
          [t("settings.home.licence"), "AGPL-3.0"],
        ]}
        to={st && !__DEMO__ ? "/settings/admin#updates" : "/settings/home#about"}
        action={st && !__DEMO__ ? t("settings.sections.admin") : t("settings.about")}
      />
    </div>
  );

  return (
    <>
      {tiles}

      <SettingsGroup title={t("settings.home.recommended")}>
        {stale && (
          <SettingRow
            icon={IconDownload}
            title={t("settings.home.backupTitle")}
            description={
              days === null
                ? t("settings.home.backupNever")
                : t("settings.home.backupOld", { count: days })
            }
            // On a phone the row is the way in, as the mockup draws it (#926).
            to={phone ? "/settings/wallet/backup" : undefined}
            control={
              !phone && (
                <Button
                  variant="default"
                  loading={backup.isPending}
                  onClick={() => backup.mutate()}
                >
                  {t("backup.download")}
                </Button>
              )
            }
          />
        )}
        {mail.available && mail.review > 0 && (
          <SettingRow
            icon={IconMail}
            title={t("settings.home.mailTitle", { count: mail.review })}
            description={t("settings.home.mailHint")}
            to={phone ? "/settings/connections/mail" : undefined}
            control={
              !phone && (
                <Button component={Link} to="/settings/connections/mail" variant="default">
                  {t("settings.open")}
                </Button>
              )
            }
          />
        )}
        {showTwoFactor && (
          <SettingRow
            icon={IconShieldLock}
            title={t("settings.home.twoFactorTitle")}
            description={t("twofa.hint")}
            to={phone ? "/settings/account#two-factor" : undefined}
            control={
              !phone && (
                <Button component={Link} to="/settings/account#two-factor" variant="default">
                  {t("settings.open")}
                </Button>
              )
            }
          />
        )}
        {!stale && !(mail.available && mail.review > 0) && !showTwoFactor && (
          <Text fz={14} c="dimmed">
            {t("settings.home.nothing")}
          </Text>
        )}
      </SettingsGroup>

      <div id="about">
        <SettingsGroup title={t("settings.about")}>
          {phone && app && (
            <SettingRow icon={IconInfoCircle} title={t("app.name")} description={version ?? "…"} />
          )}
          <SettingRow
            icon={IconLicense}
            title={t("settings.home.licence")}
            description={<Trans i18nKey="about.licence" components={{ b: <b /> }} />}
          />
          {links.map(([title, hint, icon, href]) => (
            <SettingRow key={href} icon={icon} title={title} description={hint} href={href} />
          ))}
        </SettingsGroup>
      </div>
    </>
  );
}
