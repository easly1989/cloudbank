import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  countReconciled,
  deleteTransaction,
  deleteTransfer,
  getTransaction,
  type ReconciledCount,
  type Transaction,
} from "../api/client";
import { askReconciled } from "../askReconciled";
import { type ConfirmOptions, useConfirm } from "../components/confirmContext";
import type { SendEdit } from "../components/TransactionForm";
import { notifyError } from "../notifyError";

export const RECONCILED = 2;

/** What the questions need of a row, in the register or on Review. */
type Row = Pick<Transaction, "id" | "accountId" | "status" | "transferId">;

/** The sides of transfers in accounts other than the one on screen. */
export const elsewhere = (found: ReconciledCount, accountId?: number) =>
  found.accounts.filter((a) => a.id !== accountId);

/**
 * Editing and deleting a row that may be reconciled, or be one side of a transfer
 * whose other side is: reconciled rows are locked, and each change asks first. An
 * edit keeps the row reconciled unless its status is changed. onChanged reads the
 * rows again, after a delete or when the page had them wrong.
 */
export function useReconciledRows(walletId: number, onChanged: () => unknown) {
  const { t } = useTranslation();
  const confirm = useConfirm();

  // Before a question that is asked in any case, and before an edit is typed:
  // what the change would touch, so that one question says it all. The page
  // cannot know: the other side of a transfer is in another account, and a row
  // may be reconciled since it was read. Undefined when it could not be asked.
  const countTouched = (ids: number[]) =>
    countReconciled(walletId, ids).catch((err: unknown) => void notifyError(err));

  const askUnlock = (body: "reconcile.lockedEdit" | "reconcile.lockedUnreconcile") =>
    confirm({
      title: t("reconcile.lockedEditTitle"),
      body: t(body),
      confirmLabel: t("reconcile.lockedEditAction"),
      careful: true,
    });
  // Which side of a transfer is reconciled: this row, the other one, or both.
  const lockedRow = (what: "Edit" | "Delete", found: ReconciledCount, accountId: number) => {
    const [other] = elsewhere(found, accountId);
    const side = !other ? "" : found.count > 1 ? "Both" : "Other";
    return t(`reconcile.locked${what}${side}`, { account: other?.name });
  };
  const askEdit = (found: ReconciledCount, accountId: number) =>
    confirm({
      title: t("reconcile.lockedEditTitle"),
      body: lockedRow("Edit", found, accountId),
      confirmLabel: t("reconcile.lockedEditAction"),
      careful: true,
    });

  // The edit in the sheet: its row's account, and how many reconciled rows it was
  // opened on.
  const [open, setOpen] = useState({ accountId: 0, known: 0 });
  /**
   * What the entry sheet opens on: the whole row, or its transfer, which the edit
   * changes on both sides. Null when it cannot be read, or the answer is no.
   */
  const openEdit = async (
    row: Row,
  ): Promise<{ whole: Transaction | null; transferId: number | null } | null> => {
    const { accountId } = row;
    if (row.transferId != null) {
      const found = await countTouched([row.id]);
      if (!found || (found.count > 0 && !(await askEdit(found, accountId)))) return null;
      setOpen({ accountId, known: found.count });
      return { whole: null, transferId: row.transferId };
    }
    // Read first: the row may have been reconciled since it was listed.
    const whole = await getTransaction(walletId, row.id).catch(
      (err: unknown) => void notifyError(err),
    );
    if (!whole) return null;
    if (whole.status !== row.status) onChanged();
    const locked = whole.status === RECONCILED;
    if (locked && !(await askUnlock("reconcile.lockedEdit"))) return null;
    setOpen({ accountId, known: locked ? 1 : 0 });
    return { whole, transferId: null };
  };
  const sendEdit: SendEdit = async (edit, unreconciles) => {
    const saved = await askReconciled(
      edit,
      (found) =>
        unreconciles ? askUnlock("reconcile.lockedUnreconcile") : askEdit(found, open.accountId),
      open.known,
    );
    if (saved === null) onChanged();
    return saved;
  };

  const deleteQuestion = (row: Row, found: ReconciledCount): ConfirmOptions => {
    // A transfer is two rows; deleting it removes both, which is the part
    // people do not expect.
    const what = row.transferId != null ? "transfers" : "transactions";
    const body = t(`${what}.confirmDeleteBody`);
    return found.count > 0
      ? {
          title: t("reconcile.lockedDeleteTitle"),
          body: `${body}\n${lockedRow("Delete", found, row.accountId)}`,
          confirmLabel: t("reconcile.lockedDeleteAction"),
          danger: true,
        }
      : {
          title: t(`${what}.confirmDeleteTitle`),
          body,
          confirmLabel: t(`${what}.confirmDeleteAction`),
          danger: true,
        };
  };
  // Null: the reader was asked about reconciled rows and said no. The page did
  // not know of them, so its rows are read again.
  const remove = useMutation({
    // Offline it fails at once, instead of waiting for the network with its pair.
    networkMode: "always",
    mutationFn: ({ row, known }: { row: Row; known: number }) =>
      askReconciled(
        (n) =>
          row.transferId != null
            ? deleteTransfer(walletId, row.transferId, n)
            : deleteTransaction(walletId, row.id, n),
        (found) => confirm(deleteQuestion(row, found)),
        known,
      ),
    // Not awaited: the row is gone, whenever the page has read the rest again.
    onSuccess: () => void onChanged(),
    onError: notifyError,
  });
  /** Asks, then deletes. onSending is told once the answer is yes; true when it is gone. */
  const deleteRow = async (row: Row, onSending?: () => void): Promise<boolean> => {
    const found = await countTouched([row.id]);
    if (!found || !(await confirm(deleteQuestion(row, found)))) return false;
    onSending?.();
    return remove.mutateAsync({ row, known: found.count }).then(
      (res) => res !== null,
      () => false,
    );
  };

  return { countTouched, askUnlock, openEdit, sendEdit, deleteRow };
}
