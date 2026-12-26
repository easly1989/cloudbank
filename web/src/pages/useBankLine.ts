import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { listBankConnections, syncBankConnection } from "../api/client";
import { bankSyncPath, showSyncResult } from "../bankSyncNotice";
import { useInApp } from "../bootQueries";
import { notifyError } from "../notifyError";
import { reviewQuery } from "./registerPaging";

/**
 * The account's bank connection, what it has to review, and Sync: the line
 * under the desktop's header, and the phone's header and More (#921).
 */
export function useBankLine(walletId: number, accountId: number) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();

  const app = useInApp();
  const connections = useQuery({
    queryKey: ["bankConnections", walletId],
    queryFn: () => listBankConnections(walletId),
    enabled: walletId > 0 && !app,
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

  return { connection, toReview, sync };
}
