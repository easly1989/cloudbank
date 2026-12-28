import { IconBuildingBank, IconDownload, type Icon } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import classes from "./AppBankSync.module.css";

function Card({
  icon: CardIcon,
  title,
  body,
  children,
}: {
  icon: Icon;
  title: string;
  body: string;
  children?: ReactNode;
}) {
  return (
    <div className={classes.card}>
      <div className={classes.row}>
        <CardIcon size={22} stroke={1.6} className={classes.icon} aria-hidden />
        <div>
          <h2 className={classes.title}>{title}</h2>
          <p className={classes.body}>{body}</p>
        </div>
      </div>
      {children}
    </div>
  );
}

/**
 * The Bank sync page in the Android app (#1012): a bank calls back a public
 * address, which a phone has not, so it says so and offers the statement import.
 */
export function AppBankSync() {
  const { t } = useTranslation();
  return (
    <div className={classes.page}>
      <Card icon={IconBuildingBank} title={t("inApp.banksTitle")} body={t("inApp.banksBody")} />
      <Card icon={IconDownload} title={t("inApp.importTitle")} body={t("inApp.importBody")}>
        <Link to="/settings/wallet/import" className={classes.button}>
          {t("inApp.import")}
        </Link>
      </Card>
    </div>
  );
}
