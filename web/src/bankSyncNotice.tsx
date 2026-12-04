import { Anchor, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";

import type { BankSyncResult } from "./api/client";

/** The Bank sync page, and one connection's card on it. */
export const bankSyncPath = (connectionId?: number) =>
  `/settings/connections/bank-sync${connectionId ? `#bank-conn-${connectionId}` : ""}`;

/** Set while the bank's consent page is open for a reconnect (#870). */
export const RECONNECTING_KEY = "cb.bankReconnecting";

/** What the callback tells the Bank sync page after a reconnect (#870). */
export type BankReconnected = { connectionId: number; autoLinked: string[] };

/**
 * What a manual sync did, said once in the same words wherever it was started:
 * Settings › Bank sync or the register (#504). A partial sync names the
 * accounts that failed and stays up longer, so it can be read. Started away
 * from Bank sync, it also leads there, where the accounts are linked (#870).
 */
export function showSyncResult(res: BankSyncResult, t: TFunction, openBankSync?: () => void) {
  const failed = res.failed ?? 0;
  const text =
    failed > 0
      ? t("banksync.syncedPartial", {
          imported: res.imported,
          reconciled: res.reconciled,
          warnings: (res.warnings ?? []).join("; "),
        })
      : t("banksync.synced", { imported: res.imported, reconciled: res.reconciled });
  const id = notifications.show({
    color: failed > 0 ? "orange" : "teal",
    // The notifications sit outside the router: the caller navigates.
    message:
      failed > 0 && openBankSync ? (
        <Stack gap={4}>
          <Text size="sm">{text}</Text>
          <Anchor
            component="button"
            type="button"
            size="sm"
            ta="left"
            onClick={() => {
              notifications.hide(id);
              openBankSync();
            }}
          >
            {t("banksync.openBankSync")}
          </Anchor>
        </Stack>
      ) : (
        text
      ),
    autoClose: failed > 0 ? 8000 : undefined,
  });
}

/**
 * How long ago an RFC3339 moment was, in the app's language: "2 hours ago",
 * "2 ore fa", "yesterday". "Now" under a minute (the minute unit would say
 * "this minute"), minutes under an hour, hours under a day, days after that.
 */
export function sinceNow(iso: string, lang: string, now = Date.now()): string {
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
  const minutes = Math.round((new Date(iso).getTime() - now) / 60000);
  if (minutes === 0) return rtf.format(0, "second");
  if (Math.abs(minutes) < 60) return rtf.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return rtf.format(hours, "hour");
  return rtf.format(Math.round(hours / 24), "day");
}
