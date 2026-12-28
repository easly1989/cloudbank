import { Button, Group, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ApiError, undoTransactionMerge } from "../api/client";
import { notifyError } from "../notifyError";

// Why an undo was refused, by the server's code.
const UNDO_REFUSED: Record<string, string> = {
  undo_conflict: "merge.undoConflict",
  undo_stale: "merge.undoStale",
};

// Undo puts back the wallet's last merge only, so there is one message at a time,
// whichever page showed it.
let shown = "";

/** Takes the message away: its merge can no longer be undone. */
export const hideMergedMessage = () => notifications.hide(shown);

/**
 * What follows a merge, in the register and on Review: which row stayed, and Undo
 * for 10 seconds. onUndone reads again what the page shows.
 */
export function useMergedMessage(walletId: number, onUndone: () => void) {
  const { t } = useTranslation();
  // The wallet and what to read again are those of the merge: the reader may have
  // gone to another wallet since, and the message is still there.
  const undo = useMutation({
    mutationFn: (merge: { walletId: number; token: string; onUndone: () => void }) =>
      undoTransactionMerge(merge.walletId, merge.token),
    onSuccess: (_, merge) => {
      merge.onUndone();
      notifications.show({ color: "green", message: t("merge.undone") });
    },
    onError: (err) => {
      // The kept row changed since, or a later merge took this one's place.
      const why = err instanceof ApiError ? UNDO_REFUSED[err.code ?? ""] : undefined;
      if (why) notifications.show({ color: "red", message: t(why) });
      else notifyError(err);
    },
  });
  return (token: string, kept: string) => {
    hideMergedMessage();
    const id = (shown = `merge-${Date.now()}`);
    notifications.show({
      id,
      color: "green",
      autoClose: 10000,
      closeButtonProps: { "aria-label": t("common.close") },
      message: (
        <Group justify="space-between" wrap="nowrap" gap="sm">
          <Text fz="sm">{t("merge.done", { row: kept })}</Text>
          <Button
            size="compact-sm"
            variant="subtle"
            // The message wraps; the action keeps its whole label.
            style={{ flexShrink: 0 }}
            onClick={() => {
              notifications.hide(id);
              undo.mutate({ walletId, token, onUndone });
            }}
          >
            {t("merge.undoMerge")}
          </Button>
        </Group>
      ),
    });
  };
}
