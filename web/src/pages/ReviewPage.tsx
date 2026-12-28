import {
  ActionIcon,
  Badge,
  Box,
  Button,
  Card,
  Divider,
  Group,
  Stack,
  Text,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useDisclosure, useMediaQuery } from "@mantine/hooks";
import {
  IconArrowLeft,
  IconArrowsLeftRight,
  IconCalendarRepeat,
  IconChecks,
  IconChevronDown,
  IconCircleCheck,
  IconFilter,
  IconGitMerge,
  IconLock,
  IconPencil,
  IconSparkles,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router-dom";
import { useConfirm } from "../components/confirmContext";

import {
  type Account,
  type DuplicatePair,
  type FinePair,
  type ReviewTxn,
  type Transaction,
  dismissAllDuplicatePairs,
  dismissDuplicatePair,
  getTransactionReview,
  listAccounts,
  listCategories,
  listPayees,
  listTemplates,
  mergeTransactions,
} from "../api/client";
import { aiUnusualKey } from "../api/ai";
import { TransactionForm } from "../components/TransactionForm";
import { useDateFormat } from "../dates";
import { formatMinor, type MoneyFormat } from "../money";
import { useWallet } from "../wallet/WalletProvider";
import { UnusualBox } from "../components/UnusualBox";
import { pairAnchor, useUnusual } from "../components/unusualData";
import { PageHeader } from "../components/PageHeader";
import { PhoneChoiceSheet } from "../components/PhoneChoiceSheet";
import { amountColor, errorColor } from "../amountTone";
import { compareRows, type CompareField, type CompareRow, type Described } from "./reviewCompare";
import { notifyError } from "../notifyError";
import { MergeRowsModal } from "./MergeRowsModal";
import { hideMergedMessage, useMergedMessage } from "./useMergedMessage";
import { RECONCILED, useReconciledRows } from "./useReconciledRows";
import { ReviewUnconfirmed } from "./ReviewUnconfirmed";
import { ReviewNeedsCategory } from "./ReviewNeedsCategory";
import { useCategoryProposals } from "./reviewProposals";

// The label each compared field goes by (#484).
// Compared fields hidden in privacy mode (#626): who, and what was written.
const PRIVATE_FIELDS = new Set(["payee", "memo", "info"]);

const FIELD_LABEL: Record<CompareField, string> = {
  amount: "transactions.amount",
  account: "transactions.account",
  transfer: "transfers.transfer",
  payee: "transactions.payee",
  category: "transactions.category",
  memo: "transactions.memo",
  info: "transactions.info",
  paymentMode: "transactions.paymentMode",
  status: "transactions.status",
  tags: "transactions.tags",
};

// How many possible duplicates are drawn at a time: a long history can hold
// thousands of pairs, and drawing them all freezes the browser.
const PAIRS_STEP = 50;

// The probably fine group's icons sit back, as the text beside them leads.
const FINE_ICON = { flexShrink: 0, opacity: 0.6 };

// A compared row's rule, between it and the next.
const ROW_RULE = "1px solid var(--mantine-color-default-border)";

function fmtFor(acc?: Account): MoneyFormat {
  return {
    fracDigits: acc?.currencyFracDigits ?? 2,
    decimalChar: acc?.currencyDecimalChar ?? ".",
    groupChar: acc?.currencyGroupChar ?? ",",
    symbol: acc?.currencySymbol ?? "",
    symbolPrefix: acc?.currencySymbolPrefix ?? false,
  };
}

// ReviewPage is the bank-sync review: imported transactions that still need a
// category (set it inline), and suspected duplicate pairs to merge, delete, edit,
// or mark "not a duplicate".
export function ReviewPage() {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const fmtDate = useDateFormat();
  const qc = useQueryClient();
  const { currentWallet } = useWallet();
  const walletId = currentWallet?.id ?? 0;

  const review = useQuery({
    // Shows its own error, so a failure does not replace the page (queryClient.ts).
    throwOnError: false,
    queryKey: ["review", walletId],
    queryFn: () => getTransactionReview(walletId),
    enabled: walletId > 0,
  });
  const accountsQuery = useQuery({
    queryKey: ["accounts", walletId],
    queryFn: () => listAccounts(walletId),
    enabled: walletId > 0,
  });
  const categoriesQuery = useQuery({
    queryKey: ["categories", walletId],
    queryFn: () => listCategories(walletId),
    enabled: walletId > 0,
  });
  const payeesQuery = useQuery({
    queryKey: ["payees", walletId],
    queryFn: () => listPayees(walletId),
    enabled: walletId > 0,
  });
  const templatesQuery = useQuery({
    queryKey: ["templates", walletId],
    queryFn: () => listTemplates(walletId),
    enabled: walletId > 0,
  });

  const accounts = useMemo(() => accountsQuery.data ?? [], [accountsQuery.data]);

  // ?account=N narrows the page to one account: the register's "to review"
  // button opens it that way (#505). Without it, the whole wallet.
  const [params, setParams] = useSearchParams();
  const onlyAccount = Number(params.get("account")) || null;
  const needs = (review.data?.needsCategory ?? []).filter(
    (r) => !onlyAccount || r.accountId === onlyAccount,
  );
  const dups = (review.data?.duplicates ?? []).filter(
    (p) => !onlyAccount || p.a.accountId === onlyAccount || p.b.accountId === onlyAccount,
  );
  // Pairs that look alike for a known reason (#995, #996): folded under the
  // others, and not among what is left to review.
  const fine = (review.data?.probablyFine ?? []).filter(
    (p) => !onlyAccount || p.a.accountId === onlyAccount || p.b.accountId === onlyAccount,
  );
  const [fineOpen, setFineOpen] = useState(false);
  const [fineShown, setFineShown] = useState(PAIRS_STEP);
  const moreFine = Math.min(PAIRS_STEP, fine.length - fineShown);
  const unconfirmed = (review.data?.unconfirmed ?? []).filter(
    (r) => !onlyAccount || r.accountId === onlyAccount,
  );
  const reversals = (review.data?.reversals ?? []).filter(
    (p) => !onlyAccount || p.payment.accountId === onlyAccount,
  );
  const snoozed = (review.data?.snoozed ?? []).filter(
    (r) => !onlyAccount || r.accountId === onlyAccount,
  );
  // The AI's unusual transactions (#700), on top: they need a look first.
  const unusual = useUnusual(walletId);
  const unusualRows = (unusual?.rows ?? []).filter(
    (r) => !onlyAccount || r.accountId === onlyAccount,
  );
  // The first pairs, and "Show more" for the rest. A double charge the AI
  // flagged is always drawn: "See the pair" scrolls to it.
  const [pairsShown, setPairsShown] = useState(PAIRS_STEP);
  const flagged = new Set(
    unusualRows
      .filter((r) => r.kind === "double")
      .map((r) => pairAnchor(r.otherId ?? 0, r.transactionId)),
  );
  let room = pairsShown;
  const drawnDups = dups.filter((p) => flagged.has(pairAnchor(p.a.id, p.b.id)) || room-- > 0);
  const moreDups = Math.min(PAIRS_STEP, dups.length - drawnDups.length);
  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  // Where the page was opened from, and so where its way out goes (#570):
  // ?from=N is the register of account N, ?from=dashboard the overview. Opened
  // from the menu there is neither, and no link: the menu is right there. It
  // is kept apart from ?account, which "Show all accounts" takes away.
  const from = params.get("from");
  const fromAccount = from && from !== "dashboard" ? accountById.get(Number(from)) : undefined;
  const back =
    from === "dashboard"
      ? { to: "/", name: t("dashboard.title") }
      : fromAccount
        ? { to: `/transactions?account=${fromAccount.id}`, name: fromAccount.name }
        : null;
  const categoryOptions = useMemo(() => {
    const cats = categoriesQuery.data ?? [];
    return cats.map((c) => ({
      value: String(c.id),
      label: c.parentId
        ? `   ${cats.find((p) => p.id === c.parentId)?.name ?? ""} › ${c.name}`
        : c.name,
    }));
  }, [categoriesQuery.data]);

  const payeeOptions = useMemo(
    () => (payeesQuery.data ?? []).map((p) => ({ value: String(p.id), label: p.name })),
    [payeesQuery.data],
  );
  const payeeById = useMemo(
    () => new Map((payeesQuery.data ?? []).map((p) => [p.id, p.name])),
    [payeesQuery.data],
  );
  const categoryName = useMemo(() => {
    const cats = categoriesQuery.data ?? [];
    const byId = new Map(cats.map((c) => [c.id, c]));
    return (id?: number | null) => {
      const c = id ? byId.get(id) : undefined;
      if (!c) return "";
      const parent = c.parentId ? byId.get(c.parentId) : undefined;
      return parent ? `${parent.name} › ${c.name}` : c.name;
    };
  }, [categoriesQuery.data]);
  const accountName = (id?: number | null) => (id && accountById.get(id)?.name) || "?";
  // Side by side on a desktop; on a phone the two stack.
  const phone = useMediaQuery("(max-width: 47.99em)", false, { getInitialValueInEffect: false });
  // Propose categories: the needs-category card's, and on a phone the bar's
  // middle button (#923).
  const proposals = useCategoryProposals(walletId, needs.length);
  // A phone's Account filter, from the bar's Filters slot (#923).
  const [accountOpen, setAccountOpen] = useState(false);

  const [editTx, setEditTx] = useState<{
    account: Account;
    tx: Transaction | null;
    transferId: number | null;
  } | null>(null);
  // The pair in the merge window, the row to keep first.
  const [merging, setMerging] = useState<[ReviewTxn, ReviewTxn] | null>(null);
  const [formOpen, form] = useDisclosure(false);

  const onError = (err: unknown) => notifyError(err);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["review", walletId] });
    void qc.invalidateQueries({ queryKey: ["register", walletId] });
    void qc.invalidateQueries({ queryKey: ["dashboard", walletId] });
    void qc.invalidateQueries({ queryKey: ["accounts", walletId] });
    void qc.invalidateQueries({ queryKey: aiUnusualKey(walletId) });
  };

  const showMerged = useMergedMessage(walletId, refresh);
  const { openEdit, sendEdit, deleteRow } = useReconciledRows(walletId, refresh);
  // A transfer or a split: the other row goes, and nothing puts it back.
  const merge = useMutation({
    mutationFn: (v: { keepId: number; dropId: number }) =>
      mergeTransactions(walletId, v.keepId, v.dropId),
    onSuccess: () => {
      // The last merge can no longer be undone either.
      hideMergedMessage();
      notifications.show({ color: "green", message: t("review.merged"), autoClose: 1600 });
    },
    onError,
    // Refused too: the page had the rows wrong.
    onSettled: refresh,
  });
  const unmergeable = (tx: ReviewTxn) => tx.isSplit || tx.transferId != null;
  const keepThis = async (tx: ReviewTxn, other: ReviewTxn) => {
    if (!unmergeable(tx) && !unmergeable(other)) return setMerging([tx, other]);
    const what = other.transferId != null ? "Transfer" : other.isSplit ? "Split" : "Plain";
    const ok = await confirm({
      title: t("review.keepAskTitle"),
      body: (
        <>
          <Trans
            i18nKey={`review.keepAsk${what}`}
            values={{
              date: fmtDate(other.date),
              amount: formatMinor(Math.abs(other.amount), fmtFor(accountById.get(other.accountId))),
              account: accountName(other.transferAccountId),
            }}
            components={{ amt: <span data-cb-sensitive style={{ whiteSpace: "nowrap" }} /> }}
          />
          {"\n\n"}
          {t("review.keepAskFinal")}
        </>
      ),
      confirmLabel: t("review.keepAskAction"),
      danger: true,
    });
    if (ok) merge.mutate({ keepId: tx.id, dropId: other.id });
  };
  const dismiss = useMutation({
    mutationFn: (v: { aId: number; bId: number }) => dismissDuplicatePair(walletId, v.aId, v.bId),
    onSuccess: refresh,
    onError,
  });
  // Every pair in the wallet, or — when the page is narrowed to one account —
  // only that account's pairs, the ones under "Show more" too: "all" is the
  // number the title and the question give. The probably fine pairs have a
  // button of their own, and each leaves the other's alone.
  const dismissAll = useMutation({
    mutationFn: async (group: "list" | "fine") => {
      if (!onlyAccount) return dismissAllDuplicatePairs(walletId, group === "fine");
      const pairs = group === "fine" ? fine : dups;
      for (const p of pairs) await dismissDuplicatePair(walletId, p.a.id, p.b.id);
      return { dismissed: pairs.length };
    },
    onSuccess: (res) => {
      refresh();
      notifications.show({
        color: "green",
        message: t("review.dismissedAll", { count: res.dismissed }),
        autoClose: 2000,
      });
    },
    onError,
  });
  const askDismissAll = async (group: "list" | "fine") => {
    const ok = await confirm({
      title: t("review.confirmDismissAllTitle", {
        count: (group === "fine" ? fine : dups).length,
      }),
      body: t("review.confirmDismissAllBody"),
      confirmLabel: t("review.dismissAll"),
    });
    if (ok) dismissAll.mutate(group);
  };
  const editRow = async (row: ReviewTxn) => {
    const account = accountById.get(row.accountId);
    const opens = account && (await openEdit(row));
    if (!opens) return;
    setEditTx({ account, tx: opens.whole, transferId: opens.transferId });
    form.open();
  };

  if (!currentWallet) return null;

  // The merge window reads the rows itself; their names are the page's.
  const named = (tx: ReviewTxn) => ({
    id: tx.id,
    payeeName: (tx.payeeId && payeeById.get(tx.payeeId)) || "",
    categoryName: categoryName(tx.categoryId),
  });

  // A transaction's compared fields, as the reader sees them.
  const describe = (tx: ReviewTxn): Described => {
    const acc = accountById.get(tx.accountId);
    return {
      amount: formatMinor(tx.amount, fmtFor(acc)),
      account: acc?.name ?? "",
      transfer: tx.transferAccountId ? accountName(tx.transferAccountId) : "",
      payee: tx.payeeId ? (payeeById.get(tx.payeeId) ?? "") : "",
      category: tx.isSplit ? t("transactions.split") : categoryName(tx.categoryId),
      memo: tx.memo,
      info: tx.info,
      paymentMode: tx.paymentMode ? t(`paymentModes.${tx.paymentMode}`) : "",
      status: t(`status.${tx.status}`),
      tags: (tx.tags ?? []).join(", "),
    };
  };

  // One side's value in a compared row. What the two share is dimmed, so the
  // differences are what the eye lands on, except the amount, whose colour would
  // be too faint to read; the memo is never cut short.
  const value = (row: CompareRow, side: "a" | "b", tx: ReviewTxn): ReactNode => {
    const text = row[side];
    if (text === "") {
      return (
        <Text size="sm" c="dimmed">
          —
        </Text>
      );
    }
    if (row.field === "amount") {
      return (
        <Text size="sm" fw={600} ff="monospace" c={amountColor(tx.amount)} data-cb-sensitive>
          {text}
        </Text>
      );
    }
    return (
      <Text
        size="sm"
        c={row.same ? "dimmed" : undefined}
        style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
        data-cb-sensitive={PRIVATE_FIELDS.has(row.field) || undefined}
      >
        {row.field === "transfer" && (
          <IconArrowsLeftRight size={13} style={{ marginRight: 4, verticalAlign: -2 }} />
        )}
        {text}
      </Text>
    );
  };

  const label = (field: CompareField) => (
    <Text size="xs" fw={600} c="dimmed" tt="uppercase" style={{ letterSpacing: "0.04em" }}>
      {t(FIELD_LABEL[field])}
    </Text>
  );

  // The reconciled row that keeping tx would delete: the other one, or the other
  // side of its transfer. Two ordinary rows become one, and nothing is lost.
  const wouldLose = (tx: ReviewTxn, other: ReviewTxn) => {
    if (!unmergeable(tx) && !unmergeable(other)) return null;
    if (other.status === RECONCILED) return { id: other.id, accountId: other.accountId };
    if (other.transferReconciledId && other.transferAccountId)
      return { id: other.transferReconciledId, accountId: other.transferAccountId };
    return null;
  };

  // The date and where the row came from, above its column.
  const heading = (tx: ReviewTxn) => (
    <Group gap={8} wrap="nowrap">
      <Text fw={700} size="sm" ff="monospace">
        {fmtDate(tx.date)}
      </Text>
      {tx.importRef?.startsWith("mail:") ? (
        <Badge size="xs" variant="dot" color="violet">
          {t("review.fromMail")}
        </Badge>
      ) : tx.importRef ? (
        <Badge size="xs" variant="dot" color="blue">
          {t("review.fromBank")}
        </Badge>
      ) : (
        <Badge size="xs" variant="dot" color="gray">
          {t("review.manual")}
        </Badge>
      )}
    </Group>
  );

  const actions = (tx: ReviewTxn, other: ReviewTxn) => {
    const lost = wouldLose(tx, other);
    const noticeId = `keep-off-${tx.id}-${other.id}`;
    return (
      <>
        <Group gap={4} wrap="nowrap">
          <Button
            size="xs"
            variant="light"
            leftSection={<IconGitMerge size={14} />}
            onClick={lost ? undefined : () => void keepThis(tx, other)}
            loading={merge.isPending}
            // Off, it stays focusable, so the notice under it is read out.
            data-disabled={lost ? true : undefined}
            aria-disabled={lost ? true : undefined}
            aria-describedby={lost ? noticeId : undefined}
          >
            {t("review.keepThis")}
          </Button>
          <Tooltip label={t("review.edit")} withArrow>
            <ActionIcon
              variant="subtle"
              size="sm"
              aria-label={t("review.edit")}
              onClick={() => void editRow(tx)}
            >
              <IconPencil size={15} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label={t("review.delete")} withArrow>
            <ActionIcon
              variant="subtle"
              size="sm"
              color="red"
              aria-label={t("review.delete")}
              onClick={() => void deleteRow(tx)}
            >
              <IconTrash size={15} />
            </ActionIcon>
          </Tooltip>
        </Group>
        {lost && (
          <Group
            id={noticeId}
            role="note"
            gap={10}
            mt="sm"
            px={12}
            py={10}
            wrap="nowrap"
            align="flex-start"
            style={{
              background: "var(--cb-attention-bg)",
              border: "1px solid var(--cb-attention-border)",
              borderRadius: "var(--mantine-radius-sm)",
            }}
          >
            <IconLock
              size={16}
              color="var(--cb-attention)"
              style={{ flexShrink: 0, marginTop: 3 }}
              aria-hidden
            />
            <Text size="sm" style={{ overflowWrap: "anywhere" }}>
              {lost.id === other.id
                ? t("review.keepOff")
                : t("review.keepOffSide", { account: accountName(lost.accountId) })}
              <br />
              <Text
                component={Link}
                to={`/transactions?account=${lost.accountId}&txn=${lost.id}`}
                inherit
                c="var(--cb-accent-text)"
                td="underline"
                style={
                  phone
                    ? { display: "inline-flex", alignItems: "center", minHeight: 44 }
                    : undefined
                }
              >
                {t("review.keepOffOpen")}
              </Text>
            </Text>
          </Group>
        )}
      </>
    );
  };

  // A pair, field by field (#484): one row per field with the two side by side,
  // so a row is as tall as its longer value and the columns stay aligned.
  const comparison = (a: ReviewTxn, b: ReviewTxn) => {
    const rows = compareRows(describe(a), describe(b));
    const cell = { padding: "6px 0", borderBottom: ROW_RULE, minWidth: 0 };
    if (phone) {
      const sides = [
        [a, b, "a"],
        [b, a, "b"],
      ] as const;
      return (
        <Stack gap="sm">
          {sides.map(([tx, other, side]) => (
            <Box
              key={tx.id}
              p="sm"
              style={{ border: ROW_RULE, borderRadius: "var(--mantine-radius-md)" }}
            >
              {heading(tx)}
              <Box
                mt={6}
                style={{
                  display: "grid",
                  gridTemplateColumns: "92px minmax(0, 1fr)",
                  columnGap: 10,
                }}
              >
                {rows.map((row) => (
                  <Fragment key={row.field}>
                    <Box style={{ ...cell, paddingTop: 8 }}>{label(row.field)}</Box>
                    <Box style={cell}>{value(row, side, tx)}</Box>
                  </Fragment>
                ))}
              </Box>
              <Box mt="sm">{actions(tx, other)}</Box>
            </Box>
          ))}
        </Stack>
      );
    }
    return (
      <Box
        style={{
          display: "grid",
          gridTemplateColumns: "max-content minmax(0, 1fr) minmax(0, 1fr)",
          columnGap: 20,
        }}
      >
        <Box style={{ ...cell, paddingBottom: 10 }} />
        <Box style={{ ...cell, paddingBottom: 10 }}>{heading(a)}</Box>
        <Box style={{ ...cell, paddingBottom: 10 }}>{heading(b)}</Box>
        {rows.map((row) => (
          <Fragment key={row.field}>
            <Box style={{ ...cell, paddingTop: 8 }}>{label(row.field)}</Box>
            <Box style={cell}>{value(row, "a", a)}</Box>
            <Box style={cell}>{value(row, "b", b)}</Box>
          </Fragment>
        ))}
        <Box />
        <Box pt="sm">{actions(a, b)}</Box>
        <Box pt="sm">{actions(b, a)}</Box>
      </Box>
    );
  };

  // One pair, with its buttons; a probably fine one says why it is.
  const pairCard = (p: DuplicatePair, reason?: FinePair["reason"]) => (
    <Card
      key={`${p.a.id}:${p.b.id}`}
      id={pairAnchor(p.a.id, p.b.id)}
      withBorder
      padding="sm"
      bg="var(--mantine-color-body)"
    >
      {reason && (
        <Group gap={6} mb="xs" wrap="nowrap">
          {reason === "schedule" ? (
            <IconCalendarRepeat size={15} style={FINE_ICON} />
          ) : (
            <IconLock size={15} style={FINE_ICON} />
          )}
          <Text size="sm" fw={600}>
            {t(`review.fineReason.${reason}`)}
          </Text>
        </Group>
      )}
      {comparison(p.a, p.b)}
      <Divider my="xs" />
      <Group justify="flex-end">
        <Button
          size="xs"
          variant="subtle"
          color="gray"
          onClick={() => dismiss.mutate({ aId: p.a.id, bId: p.b.id })}
          loading={dismiss.isPending}
        >
          {t("review.notDuplicate")}
        </Button>
      </Group>
    </Card>
  );

  const fineGroup = fine.length > 0 && (
    <Box pt="sm" style={{ borderTop: ROW_RULE }} data-testid="review-probably-fine">
      <UnstyledButton
        onClick={() => setFineOpen((o) => !o)}
        aria-expanded={fineOpen}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          width: "100%",
          // A thumb's target on a phone.
          minHeight: phone ? 44 : undefined,
        }}
      >
        <IconCircleCheck size={16} style={FINE_ICON} />
        <Text size="sm" fw={600}>
          {t("review.probablyFine", { count: fine.length })}
        </Text>
        <IconChevronDown
          size={16}
          style={{
            marginLeft: "auto",
            opacity: 0.6,
            transform: fineOpen ? "rotate(180deg)" : undefined,
          }}
        />
      </UnstyledButton>
      {fineOpen && (
        <Stack gap="sm" mt="xs">
          <Group justify="space-between" gap="xs">
            <Text c="dimmed" size="sm">
              {t("review.probablyFineHint")}
            </Text>
            <Button
              size="xs"
              h={phone ? 44 : undefined}
              variant="light"
              color="gray"
              loading={dismissAll.isPending && dismissAll.variables === "fine"}
              onClick={() => void askDismissAll("fine")}
            >
              {t("review.dismissAll")}
            </Button>
          </Group>
          {fine.slice(0, fineShown).map((p) => pairCard(p, p.reason))}
          {moreFine > 0 && (
            <Button
              variant="default"
              h={phone ? 44 : undefined}
              onClick={() => setFineShown((n) => n + PAIRS_STEP)}
            >
              {t("review.showMore", { count: moreFine })}
            </Button>
          )}
        </Stack>
      )}
    </Box>
  );

  // Kept while only snoozed rows are left: they can be brought back.
  const unconfirmedBlock = (unconfirmed.length > 0 ||
    reversals.length > 0 ||
    snoozed.length > 0) && (
    <ReviewUnconfirmed
      walletId={walletId}
      unconfirmed={unconfirmed}
      reversals={reversals}
      snoozed={snoozed}
      accountById={accountById}
      fmtFor={fmtFor}
      categoryName={categoryName}
      onChanged={refresh}
    />
  );

  const done =
    review.isSuccess &&
    needs.length === 0 &&
    dups.length === 0 &&
    unconfirmed.length === 0 &&
    reversals.length === 0 &&
    unusualRows.length === 0;
  const scopeName = onlyAccount ? accountById.get(onlyAccount)?.name : undefined;

  return (
    <Stack>
      <Stack gap={6}>
        {back && (
          // One way out, and it says where it goes, as Settings' does.
          <Text
            component={Link}
            to={back.to}
            c="dimmed"
            fz={13}
            data-testid="review-back"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              width: "fit-content",
              // A thumb's target on a phone.
              minHeight: phone ? 44 : undefined,
            }}
          >
            <IconArrowLeft size={14} />
            {back.name}
          </Text>
        )}
        <PageHeader
          tour="review"
          title={t("review.title")}
          hint={t("review.hint")}
          bar={{
            // With the AI off, nothing to file or proposals already on screen
            // (as the desktop's button gives way to their summary), the
            // frame's Add transaction.
            main:
              proposals.aiOn && needs.length > 0 && !proposals.proposing
                ? {
                    label: t("review.propose.button"),
                    short: t("review.propose.short"),
                    icon: IconSparkles,
                    disabled: proposals.propose.isPending,
                    onClick: () => proposals.propose.mutate(),
                  }
                : undefined,
            filters: {
              label: t("transactions.account"),
              icon: IconFilter,
              count: onlyAccount ? 1 : undefined,
              open: accountOpen,
              onClick: () => setAccountOpen((o) => !o),
            },
            more: [
              dups.length > 0 && {
                label: t("review.dismissAll"),
                icon: IconChecks,
                disabled: dismissAll.isPending,
                onClick: () => void askDismissAll("list"),
              },
            ],
          }}
        />
      </Stack>

      {onlyAccount && (
        <Group gap="xs" data-testid="review-account-filter">
          <Badge variant="light" size="lg">
            {accountById.get(onlyAccount)?.name ?? t("review.oneAccount")}
          </Badge>
          <Button
            variant="subtle"
            size="compact-sm"
            h={phone ? 44 : undefined}
            onClick={() => {
              params.delete("account");
              setParams(params, { replace: true });
            }}
          >
            {t("review.allAccounts")}
          </Button>
        </Group>
      )}

      {unusual && unusualRows.length > 0 && (
        <UnusualBox walletId={walletId} unusual={{ ...unusual, rows: unusualRows }} />
      )}

      {review.isError && <Text c={errorColor}>{t("review.error")}</Text>}

      {/* Nothing left: an end, with the way back, instead of two empty cards.
          It does not leave by itself: the reader may want another account. */}
      {done && (
        <Box
          data-testid="review-done"
          maw={640}
          p={28}
          style={{
            border: "1px dashed var(--cb-shell-card-border)",
            borderRadius: 12,
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-start",
            gap: 12,
          }}
        >
          <Text component="h3" m={0} fz={16} fw={600}>
            {t("review.doneTitle")}
          </Text>
          <Text m={0} fz={14} c="dimmed" lh={1.5}>
            {scopeName ? t("review.doneBodyAccount", { name: scopeName }) : t("review.doneBody")}
          </Text>
          {back && (
            <Button component={Link} to={back.to}>
              {t("review.backTo", { name: back.name })}
            </Button>
          )}
        </Box>
      )}

      {!phone && unconfirmedBlock}

      {!done && (
        <ReviewNeedsCategory
          walletId={walletId}
          needs={needs}
          accountById={accountById}
          fmtFor={fmtFor}
          categoryOptions={categoryOptions}
          payeeOptions={payeeOptions}
          onChanged={refresh}
          proposals={proposals}
        />
      )}

      {/* On a phone the rows that need a category come first (#923). */}
      {phone && unconfirmedBlock}

      {/* With nothing left to review, only for the pairs that are probably fine. */}
      {(!done || fine.length > 0) && (
        <Card withBorder data-tour="review-duplicates">
          <Stack gap="sm">
            {/* Wraps on a phone, where the title and the button do not fit one line. */}
            <Group justify="space-between" gap="xs">
              <Text fw={600}>{t("review.duplicates", { count: dups.length })}</Text>
              {/* On a phone it is in More. */}
              {dups.length > 0 && !phone && (
                <Button
                  size="xs"
                  variant="light"
                  color="gray"
                  loading={dismissAll.isPending && dismissAll.variables === "list"}
                  onClick={() => void askDismissAll("list")}
                >
                  {t("review.dismissAll")}
                </Button>
              )}
            </Group>
            {dups.length === 0 && !done && (
              <Text c="dimmed" size="sm">
                {t("review.duplicatesEmpty")}
              </Text>
            )}
            {drawnDups.map((p) => pairCard(p))}
            {moreDups > 0 && (
              <Button
                variant="default"
                h={phone ? 44 : undefined}
                onClick={() => setPairsShown((n) => n + PAIRS_STEP)}
              >
                {t("review.showMore", { count: moreDups })}
              </Button>
            )}
            {fineGroup}
          </Stack>
        </Card>
      )}

      {phone && (
        <PhoneChoiceSheet
          opened={accountOpen}
          onClose={() => setAccountOpen(false)}
          title={t("transactions.account")}
          options={[
            { value: "", label: t("review.allAccountsOption") },
            ...accounts
              .filter((a) => !a.closed || a.id === onlyAccount)
              .map((a) => ({ value: String(a.id), label: a.name })),
          ]}
          value={onlyAccount ? String(onlyAccount) : ""}
          onChange={(v) => {
            if (v) params.set("account", v);
            else params.delete("account");
            setParams(params, { replace: true });
          }}
        />
      )}

      {merging && (
        <MergeRowsModal
          walletId={walletId}
          rows={[named(merging[0]), named(merging[1])]}
          keepId={merging[0].id}
          fmt={fmtFor(accountById.get(merging[0].accountId))}
          accountName={accountName(merging[0].accountId)}
          onClose={() => setMerging(null)}
          onMerged={(token, _, kept) => {
            setMerging(null);
            refresh();
            showMerged(token, kept);
          }}
        />
      )}

      {editTx && (
        <TransactionForm
          sendEdit={sendEdit}
          opened={formOpen}
          onClose={() => {
            form.close();
            setEditTx(null);
          }}
          walletId={walletId}
          account={editTx.account}
          editing={editTx.tx}
          editingTransferId={editTx.transferId}
          onSaved={refresh}
          templates={(templatesQuery.data ?? []).filter((tpl) => !tpl.isTransfer)}
          onTemplateSaved={() => void qc.invalidateQueries({ queryKey: ["templates", walletId] })}
        />
      )}
    </Stack>
  );
}
