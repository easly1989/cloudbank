import { Button, Group, Text, Tooltip } from "@mantine/core";
import { IconBuildingBank, IconRefresh } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";

import { listBankConnections, syncBankConnection } from "../api/client";
import { bankSyncPath, showSyncResult, sinceNow } from "../bankSyncNotice";
import { notifyError } from "../notifyError";
import { reviewQuery } from "./registerPaging";

/**
 * The account's line to its bank and to what wants reviewing, under the
 * register's header. Shown only when there is something to say.
 *
 * - When the account is linked to a bank connection (#504): when it last
 *   synced, and Sync, which fetches the whole connection — the other accounts
 *   it feeds come along, as they would from Settings.
 * - When the account has rows to review (#505): imported rows without a
 *   category, or possible duplicates. That is not tied to the bank: a file
 *   import and two hand-entered rows can need it just as well. The button
 *   opens Review on this account.
 */
export function RegisterBankRow({
  walletId,
  accountId,
  inline = false,
}: {
  walletId: number;
  accountId: number;
  /** Beside the account's name in the header (desktop, #535): no row of its
      own, set off from the name by a rule. */
  inline?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();

  const connections = useQuery({
    queryKey: ["bankConnections", walletId],
    queryFn: () => listBankConnections(walletId),
    enabled: walletId > 0,
  });
  const review = useQuery({ ...reviewQuery(walletId), enabled: walletId > 0 });

  const connection = (connections.data ?? []).find((c) =>
    (c.linkedAccountIds ?? []).includes(accountId),
  );
  const toReview =
    (review.data?.needsCategory ?? []).filter((r) => r.accountId === accountId).length +
    (review.data?.duplicates ?? []).filter(
      (p) => p.a.accountId === accountId || p.b.accountId === accountId,
    ).length +
    // Rows from bank mails the bank has not booked (#660).
    (review.data?.unconfirmed ?? []).filter((r) => r.accountId === accountId).length +
    (review.data?.reversals ?? []).filter((p) => p.payment.accountId === accountId).length;

  const sync = useMutation({
    mutationFn: () => syncBankConnection(walletId, connection!.id),
    onSuccess: (res) => {
      // Accounts that failed are linked again on the Bank sync page (#870).
      const id = connection!.id;
      showSyncResult(res, t, () => void navigate(bankSyncPath(id)));
      void qc.invalidateQueries({ queryKey: ["register", walletId] });
      void qc.invalidateQueries({ queryKey: ["accounts", walletId] });
      void qc.invalidateQueries({ queryKey: ["bankConnections", walletId] });
      void qc.invalidateQueries({ queryKey: ["review", walletId] });
    },
    onError: (err: unknown) => notifyError(err),
  });

  if (!connection && toReview === 0) return null;

  // The last sync that read the bank: an attempt that failed or read nothing
  // does not count (#865).
  const last = connection?.lastSyncedAt;
  return (
    <Group
      gap="xs"
      wrap="nowrap"
      data-testid="register-bank-row"
      className={inline ? "cb-bank-inline" : undefined}
    >
      {connection && (
        <Tooltip
          label={`${connection.name || t("banksync.unnamed")} · ${
            last ? sinceNow(last, i18n.language) : t("banksync.neverSynced")
          }`}
          openDelay={300}
        >
          <Group gap={6} wrap="nowrap" style={{ minWidth: 0, flex: "0 1 auto" }}>
            <IconBuildingBank size={16} style={{ flexShrink: 0, opacity: 0.7 }} />
            {/* Below 360px the two buttons need the row; the time stays in
                the tooltip's reach through the icon. */}
            <Text size="sm" c="dimmed" truncate className="cb-label-long">
              {last ? sinceNow(last, i18n.language) : t("banksync.neverSynced")}
            </Text>
          </Group>
        </Tooltip>
      )}
      {!inline && <span style={{ flex: 1 }} />}
      {connection && (
        <Button
          size="compact-sm"
          variant="light"
          style={{ flexShrink: 0 }}
          leftSection={<IconRefresh size={14} />}
          loading={sync.isPending}
          onClick={() => sync.mutate()}
        >
          {t("register.sync")}
        </Button>
      )}
      {toReview > 0 && (
        <Button
          size="compact-sm"
          variant="light"
          color="orange"
          style={{ flexShrink: 0 }}
          component={Link}
          to={`/review?account=${accountId}&from=${accountId}`}
        >
          {t("register.toReview", { count: toReview })}
        </Button>
      )}
    </Group>
  );
}
