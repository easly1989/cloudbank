import {
  Alert,
  Box,
  Button,
  Center,
  Group,
  Loader,
  Modal,
  Radio,
  Select,
  Stack,
  Text,
  VisuallyHidden,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import { IconArrowRight, IconFileImport, IconLock, IconTransfer } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useContext, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { amountColor } from "../amountTone";
import {
  ApiError,
  countReconciled,
  getRegisterWindow,
  getTransaction,
  moveTransaction,
  type Account,
  type Category,
  type Payee,
  type Transaction,
} from "../api/client";
import { ConfirmingContext, useConfirm } from "../components/confirmContext";
import { useDateFormat } from "../dates";
import { formatMinor, type MoneyFormat } from "../money";
import { notifyError } from "../notifyError";
import { todayISO } from "../useToday";
import { Foot } from "./MergeRowsModal";

const RECONCILED = 2;
const INNER_RADIUS = "var(--mantine-radius-sm)";
// The replacement choice that is no transaction.
const NONE = "none";

// The row, the account or the replacement is not what the dialog showed: it is
// read again rather than refused in the server's words.
const CHANGED = new Set([
  "touches_reconciled",
  "invalid_replacement",
  "invalid_account",
  "same_account",
  "account_closed",
  "currency_mismatch",
  "other_side",
  "not_found",
]);

/** An account's figures on the reader's today, and its rows of this amount. */
const figures = async (walletId: number, accountId: number, amount: number) => {
  const q = new URLSearchParams({
    today: todayISO(),
    hideReconciled: "true",
    amountMin: String(amount),
    amountMax: String(amount),
  });
  return getRegisterWindow(walletId, accountId, 0, 200, q.toString());
};

/**
 * Moves a transaction to another account, and shows first what that changes. A
 * reconciled one arrives as cleared: another of the same amount can be reconciled
 * in its place, and without one the reader is asked once more. All of it is saved
 * together, when the reader moves it.
 */
export function MoveModal({
  walletId,
  id,
  accounts,
  payees,
  categories,
  fmt,
  onChanged,
  onEnd,
}: {
  walletId: number;
  id: number;
  accounts: Account[];
  payees: Payee[];
  categories: Category[];
  fmt: MoneyFormat;
  /** Something was saved. */
  onChanged: () => void;
  /** The account it was moved to, or null when it was not. */
  onEnd: (movedTo: number | null) => void;
}) {
  const { t } = useTranslation();
  const phone = useMediaQuery("(max-width: 47.99em)") ?? false;
  const fmtDate = useDateFormat();
  const confirm = useConfirm();
  const asking = useContext(ConfirmingContext);
  const [target, setTarget] = useState<string | null>(null);
  const [pick, setPick] = useState<string | null>(null);

  const found = useQuery({
    // Shows its own error, so a failure does not replace the page (queryClient.ts).
    throwOnError: false,
    queryKey: ["move", walletId, id],
    queryFn: async () => {
      const tx = await getTransaction(walletId, id);
      const [from, both] = await Promise.all([
        figures(walletId, tx.accountId, tx.amount),
        tx.transferId == null ? null : countReconciled(walletId, [id]),
      ]);
      return {
        tx,
        summary: from.summary,
        otherReconciled: !!both?.accounts.some((a) => a.id === tx.transferAccountId),
        // The nearest in time first: the likeliest to be on the same statement.
        replacements: from.rows
          .filter((r) => r.id !== id)
          .sort((a, b) => daysApart(a.date, tx.date) - daysApart(b.date, tx.date)),
      };
    },
    gcTime: 0,
  });
  const tx = found.data?.tx;
  const locked = tx?.status === RECONCILED;
  const from = accounts.find((a) => a.id === tx?.accountId);
  const options = accounts.filter(
    (a) =>
      !a.closed &&
      a.id !== from?.id &&
      a.currencyId === from?.currencyId &&
      a.id !== tx?.transferAccountId,
  );
  const to = options.find((a) => String(a.id) === target);
  // What becomes of the reconciled balance: another takes the row's place, or none.
  const reconciled = found.data?.summary.reconciled ?? 0;
  const swap = locked && pick != null && pick !== NONE;
  const alone = locked && (pick === NONE || found.data?.replacements.length === 0);
  const there = useQuery({
    throwOnError: false,
    queryKey: ["move-to", walletId, to?.id],
    enabled: !!tx && !!to,
    queryFn: () => figures(walletId, to!.id, tx!.amount),
    gcTime: 0,
  });

  const refused = (err: Error) => {
    if (err instanceof ApiError && CHANGED.has(err.code ?? "")) {
      notifications.show({ color: "yellow", message: t("move.changed") });
      setPick(null);
      onChanged();
      void found.refetch();
    } else notifyError(err);
  };
  const move = useMutation({
    mutationFn: (accountId: number) =>
      moveTransaction(walletId, id, accountId, locked ? 1 : 0, swap ? Number(pick) : undefined),
    onSuccess: (_res, accountId) => {
      onChanged();
      onEnd(accountId);
    },
    onError: refused,
  });
  // A figure never breaks before its currency sign.
  const money = (minor: number) => formatMinor(minor, fmt).replace(/ /g, "\u00a0");
  const accountName = (accountId?: number | null) =>
    accounts.find((a) => a.id === accountId)?.name ?? "";
  const submit = async () => {
    if (alone && tx!.amount !== 0) {
      const account = from?.name;
      const sure = await confirm({
        title: t("move.breakTitle", { account }),
        body: (
          <>
            {t("move.breakBody", { account })}
            {"\n\n"}
            {t("move.reconciledBalance", { account })}
            {": "}
            <span data-cb-sensitive>
              {money(reconciled)} → {money(reconciled - tx!.amount)}
            </span>
          </>
        ),
        confirmLabel: t("move.breakAction"),
        cancelLabel: t("move.breakCancel"),
        danger: true,
      });
      if (!sure) return;
    }
    move.mutate(to!.id);
  };
  const nameOf = (r: Transaction) =>
    r.transferId != null
      ? t(r.amount > 0 ? "move.transferFrom" : "move.transferTo", {
          account: accountName(r.transferAccountId),
        })
      : r.payeeName || payees.find((p) => p.id === r.payeeId)?.name || r.memo || t("move.noPayee");
  const categoryOf = (r: Transaction) =>
    r.transferId != null
      ? null
      : r.isSplit
        ? t("transactions.split")
        : categories.find((c) => c.id === r.categoryId)?.name;

  const card = (r: Transaction) => (
    <Group
      justify="space-between"
      wrap="nowrap"
      gap="sm"
      p="sm"
      style={{
        border: "1px solid var(--mantine-color-default-border)",
        borderRadius: INNER_RADIUS,
      }}
      data-testid="move-row"
    >
      <Box style={{ minWidth: 0 }}>
        <Text fw={500} fz={14} style={{ overflowWrap: "anywhere" }}>
          {nameOf(r)}
        </Text>
        <Text fz={12} c="dimmed">
          {[fmtDate(r.date), categoryOf(r), t(`status.${r.status}`)].filter(Boolean).join(" · ")}
        </Text>
      </Box>
      <Group gap={6} wrap="nowrap">
        {locked && <IconLock size={14} opacity={0.6} aria-hidden />}
        <Amount minor={r.amount} text={money(r.amount)} />
      </Group>
    </Group>
  );

  // Only for a reconciled one that has a transaction to take its place.
  const replacement = (replacements: Transaction[]) =>
    replacements.length === 0 ? (
      <Text fz={14}>{t("move.replaceNone", { account: from?.name })}</Text>
    ) : (
      <Radio.Group
        value={pick}
        onChange={setPick}
        label={t("move.replace")}
        description={t("move.replaceHint", { account: from?.name })}
      >
        <Stack gap={8} mt="sm">
          {replacements.map((r) => (
            <Radio.Card
              key={r.id}
              value={String(r.id)}
              p="sm"
              radius={INNER_RADIUS}
              aria-label={`${nameOf(r)}, ${fmtDate(r.date)}, ${t(`status.${r.status}`)}`}
            >
              <Group wrap="nowrap" gap="sm">
                <Radio.Indicator />
                <Box style={{ flex: 1, minWidth: 0 }}>
                  <Text fz={14} fw={500} style={{ overflowWrap: "anywhere" }}>
                    {nameOf(r)}
                  </Text>
                  <Text fz={12} c="dimmed">
                    {fmtDate(r.date)} · {t(`status.${r.status}`)}
                  </Text>
                </Box>
                <Amount minor={r.amount} text={money(r.amount)} />
              </Group>
            </Radio.Card>
          ))}
          <Radio.Card value={NONE} p="sm" radius={INNER_RADIUS} aria-label={t("move.onlyThis")}>
            <Group wrap="nowrap" gap="sm">
              <Radio.Indicator />
              <Text fz={14}>{t("move.onlyThis")}</Text>
            </Group>
          </Radio.Card>
        </Stack>
      </Radio.Group>
    );

  const body = () => {
    const { summary, otherReconciled, replacements } = found.data!;
    // Today's balance does not have a later transaction in it.
    const later = tx!.date > todayISO();
    const label = later ? "move.futureBalance" : "move.balance";
    const of = (s: { today: number; future: number }) => (later ? s.future : s.today);
    const toNow = there.data && of(there.data.summary);
    if (options.length === 0) return <Text fz={14}>{t("move.noAccount")}</Text>;
    return (
      <>
        {locked && <Text fz={14}>{t("move.locked")}</Text>}
        <Select
          label={t("move.to")}
          placeholder={t("move.pick")}
          data={options.map((a) => ({ value: String(a.id), label: a.name }))}
          value={to ? target : null}
          onChange={setTarget}
          allowDeselect={false}
          searchable={options.length > 8}
        />
        {locked && replacement(replacements)}
        <Changes title={t("move.changes")}>
          <Change label={t("move.account")} was={from?.name ?? ""} becomes={to?.name} />
          <Change
            label={t(label, { account: from?.name })}
            was={money(of(summary))}
            becomes={to && money(of(summary) - tx!.amount)}
            sensitive
          />
          {to && (
            <Change
              label={t(label, { account: to.name })}
              was={toNow == null ? "…" : money(toNow)}
              becomes={toNow == null ? undefined : money(toNow + tx!.amount)}
              sensitive
            />
          )}
          {locked && (
            <Change
              label={t("move.reconciledBalance", { account: from?.name })}
              was={swap ? t("move.same", { amount: money(reconciled) }) : money(reconciled)}
              becomes={alone ? money(reconciled - tx!.amount) : undefined}
              sensitive
            />
          )}
        </Changes>
        {tx!.transferId != null && (
          <Alert variant="light" icon={<IconTransfer size={18} />} p="sm">
            {t(otherReconciled ? "move.otherSideReconciled" : "move.otherSide", {
              account: accountName(tx!.transferAccountId),
            })}
          </Alert>
        )}
        {tx!.fromFile && (
          <Alert variant="light" color="yellow" icon={<IconFileImport size={18} />} p="sm">
            {t("move.fileAgain", { account: from?.name })}
          </Alert>
        )}
        <Text fz={12} c="dimmed">
          {t(locked ? "move.restCleared" : "move.rest")}
        </Text>
      </>
    );
  };

  return (
    <Modal
      opened
      onClose={() => onEnd(null)}
      size={560}
      fullScreen={phone}
      title={t("move.title")}
      closeOnEscape={!asking}
      closeButtonProps={{ "aria-label": t("common.close") }}
      // On a phone the buttons are at the foot of the screen, however little is
      // above them.
      styles={
        phone
          ? {
              content: { display: "flex", flexDirection: "column" },
              body: { flex: 1, display: "flex", flexDirection: "column" },
            }
          : undefined
      }
    >
      <Stack gap="md" style={{ flex: 1 }}>
        {found.isError ? (
          <Stack align="center" gap="sm" py="lg">
            <Text fz={14}>{t("move.loadFailed")}</Text>
            <Button variant="default" onClick={() => void found.refetch()}>
              {t("move.retry")}
            </Button>
          </Stack>
        ) : !tx ? (
          <Center h={160}>
            <Loader size="sm" />
          </Center>
        ) : (
          <>
            {card(tx)}
            {body()}
          </>
        )}
      </Stack>
      <Foot>
        <Button variant="default" disabled={move.isPending} onClick={() => onEnd(null)}>
          {t("common.cancel")}
        </Button>
        <Button
          disabled={!to || (locked && !swap && !alone) || found.isFetching || found.isError}
          loading={move.isPending}
          onClick={() => void submit()}
        >
          {t("move.move")}
        </Button>
      </Foot>
    </Modal>
  );
}

const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b));

function Amount({ minor, text }: { minor: number; text: string }) {
  return (
    <Text
      fz={14}
      fw={500}
      ff="monospace"
      c={amountColor(minor)}
      style={{ whiteSpace: "nowrap" }}
      data-cb-sensitive
    >
      {text}
    </Text>
  );
}

function Changes({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Box
      p="sm"
      style={{ background: "var(--mantine-color-default-hover)", borderRadius: INNER_RADIUS }}
    >
      <Text fz={12} fw={500} c="dimmed" mb={6}>
        {title}
      </Text>
      <Stack gap={8}>{children}</Stack>
    </Box>
  );
}

/** A figure as it is and, once that is known, as it will be. */
function Change({
  label,
  was,
  becomes,
  sensitive,
}: {
  label: string;
  was: string;
  becomes?: string;
  sensitive?: boolean;
}) {
  return (
    <Group justify="space-between" gap={4} data-testid={`change-${label}`}>
      <Text fz={14}>{label}</Text>
      <Group gap={6} wrap="nowrap" ml="auto" data-cb-sensitive={sensitive || undefined}>
        <Text fz={14} c={becomes == null ? undefined : "dimmed"}>
          {was}
        </Text>
        {becomes != null && (
          <>
            <IconArrowRight size={14} aria-hidden />
            <VisuallyHidden>→</VisuallyHidden>
            <Text fz={14} fw={500}>
              {becomes}
            </Text>
          </>
        )}
      </Group>
    </Group>
  );
}
