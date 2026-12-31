import {
  Badge,
  Box,
  Button,
  Center,
  Group,
  Loader,
  Modal,
  Radio,
  Stack,
  Text,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { IconLock } from "@tabler/icons-react";
import { notifications } from "@mantine/notifications";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useContext, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, getTransaction, listVehicles, mergeRows } from "../api/client";
import { amountColor } from "../amountTone";
import { askReconciled } from "../askReconciled";
import { ConfirmingContext, useConfirm } from "../components/confirmContext";
import { useDateFormat } from "../dates";
import { formatMinor, type MoneyFormat } from "../money";
import { notifyError } from "../notifyError";
import { CategoryCell, LeadCell, ROW_HEIGHT, ROW_HEIGHT_WITH_SUB } from "./RegisterTable";
import { BAND_INSET, ROW_COLUMNS, ROW_GAP, ROW_TYPE, STATUS_COLORS } from "./registerTheme";
import {
  bankFirst,
  choose,
  currentPicks,
  fuelTogether,
  keepOwn,
  lockedField,
  mergedRow,
  sameField,
  shownFields,
  takeFromOther,
  type MergeField,
  type MergeRow,
  type Picks,
  type Side,
} from "./mergeRows";

// Why the server refused a merge, by its code: the rows changed meanwhile.
const MERGE_REFUSED: Record<string, string> = {
  different_accounts: "merge.why.accounts",
  not_mergeable: "merge.why.kind",
  not_found: "merge.gone",
  reconciled_fields: "merge.nowReconciled",
  fields_differ: "merge.changed",
};

// Inside the dialog: the modal's radius less its padding is below zero, so the
// smallest radius the theme has.
const INNER_RADIUS = "var(--mantine-radius-sm)";
// The columns a register row shows by default, less the running balance the
// merged row does not have yet.
const PREVIEW_COLUMNS = ["date", "payee", "category", "status", "amount"]
  .map((c) => ROW_COLUMNS[c])
  .join(" ");

/** One tab stop per radiogroup: the checked card, else the first. */
const rovingTab = (checked: boolean, anyChecked: boolean, first: boolean) =>
  checked || (!anyChecked && first) ? 0 : -1;

/** An unchecked indicator's ring in the dimmed colour, 3:1 on light and dark. */
const ringStyle = (checked: boolean) =>
  checked ? undefined : { borderColor: "var(--mantine-color-dimmed)" };

const FIELD_LABEL: Record<MergeField, string> = {
  date: "transactions.date",
  payee: "transactions.payee",
  category: "transactions.category",
  memo: "transactions.memo",
  vehicle: "transactions.vehicle",
  info: "transactions.info",
  paymentMode: "transactions.paymentMode",
  tags: "transactions.tags",
  status: "transactions.status",
  amount: "transactions.amount",
};

/** A row to merge: which one, and the names of its payee and category. */
type NamedRow = Pick<MergeRow, "id" | "payeeName" | "categoryName">;

interface MergeProps {
  walletId: number;
  rows: [NamedRow, NamedRow];
  /** The row whose fields are chosen when it opens: Review's Keep this. */
  keepId?: number;
  fmt: MoneyFormat;
  accountName: string;
  onClose: () => void;
  /** Review's: its pair waits while the merge is being sent. Null sends nothing. */
  sendMerge?: <T>(merge: () => Promise<T | null>) => Promise<T | null>;
  /** The merge's undo token, the row that stayed and a line naming it. */
  onMerged: (token: string, keptId: number, kept: string) => void;
}

/**
 * Merges two rows of an account into one, field by field (#786). It opens from two
 * selected rows of the register (#886), or a pair of Review (#999).
 */
export function MergeRowsModal(props: MergeProps) {
  const { t } = useTranslation();
  // It is mounted open and unmounted to close, so Mantine never gives the focus
  // back to what opened it.
  const [opener] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      setTimeout(() => {
        if (document.activeElement === document.body && opener instanceof HTMLElement)
          opener.focus({ preventScroll: true });
      });
    },
    [opener],
  );
  const phone = useMediaQuery("(max-width: 47.99em)") ?? false;
  // Merge may ask first: the Escape that answers it must not close the choices.
  const asking = useContext(ConfirmingContext);
  return (
    <Modal
      opened
      onClose={props.onClose}
      closeOnEscape={!asking}
      size={760}
      fullScreen={phone}
      title={t("merge.title")}
      // The title and the buttons stay in view: what has the focus stops clear of them.
      styles={{ content: { scrollPadding: "80px 0" } }}
    >
      <MergeChoices {...props} phone={phone} />
    </Modal>
  );
}

const PAD = "var(--mb-padding, var(--mantine-spacing-md))";

/** The dialog's buttons, always in view at its foot. */
export function Foot({ children }: { children: ReactNode }) {
  return (
    <Group
      justify="flex-end"
      gap={12}
      style={{
        position: "sticky",
        bottom: 0,
        zIndex: 1,
        margin: `24px calc(-1 * ${PAD}) calc(-1 * ${PAD})`,
        padding: `12px ${PAD}`,
        background: "var(--mantine-color-body)",
        borderTop: "1px solid var(--mantine-color-default-border)",
      }}
    >
      {children}
    </Group>
  );
}

/** The two rows side by side, a choice per field, and the row they make. */
function MergeChoices({
  walletId,
  rows,
  keepId,
  fmt,
  accountName,
  phone,
  onClose,
  sendMerge = (merge) => merge(),
  onMerged,
}: MergeProps & { phone: boolean }) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const fmtDate = useDateFormat();
  const qc = useQueryClient();
  // The lists leave out tags or the date a row was added: each row is read whole,
  // keeping the page's names for its payee and category.
  const whole = useQuery({
    // Shows its own error, so a failure does not replace the page (queryClient.ts).
    throwOnError: false,
    queryKey: ["merge-rows", walletId, rows[0].id, rows[1].id],
    queryFn: () => Promise.all(rows.map((r) => getTransaction(walletId, r.id))),
    gcTime: 0,
  });
  const [chosen, setChosen] = useState<Partial<Picks>>({});
  const named = (i: Side): MergeRow => ({
    ...whole.data![i],
    payeeName: rows[i].payeeName,
    categoryName: rows[i].categoryName,
  });
  const pair = whole.data && bankFirst(named(0), named(1));
  const keep = pair && keepId !== undefined ? (pair[0].id === keepId ? 0 : 1) : undefined;
  const picks = pair && currentPicks(pair, chosen, keep);

  const vehicles = useQuery({
    // A name that cannot be read is not worth the page.
    throwOnError: false,
    queryKey: ["vehicles", walletId],
    queryFn: () => listVehicles(walletId),
    enabled: !!pair && !sameField(pair, "vehicle"),
  });

  // Something changed under the dialog: show the rows as they are now.
  const reread = () => {
    for (const key of ["register", "review"])
      void qc.invalidateQueries({ queryKey: [key, walletId] });
    void whole.refetch();
  };
  const merge = useMutation({
    // Offline it fails at once, instead of waiting for the network.
    networkMode: "always",
    mutationFn: () =>
      sendMerge(() =>
        askReconciled(
          (known) =>
            mergeRows(
              walletId,
              pair![0].id,
              pair![1].id,
              takeFromOther(pair!, picks!),
              keepOwn(pair!, picks!),
              known,
            ),
          // One counts only when something of it changes, as an edit of it would.
          ({ count }) =>
            confirm({
              title: t("reconcile.lockedMergeTitle"),
              body: t(count > 1 ? "reconcile.lockedMergeBoth" : "reconcile.lockedMerge"),
              confirmLabel: t("reconcile.lockedMergeAction"),
              careful: true,
            }),
        ),
      ),
    onSuccess: (res) => {
      if (!res) return reread();
      const kept = mergedRow(pair!, picks!);
      onMerged(
        res.token,
        kept.id,
        // Date and amount never break inside: non-breaking hyphens and spaces.
        `${fmtDate(kept.date).replace(/-/g, "\u2011")} · ${kept.payeeName || kept.memo || "—"} · ${formatMinor(kept.amount, fmt).replace(/ /g, "\u00a0").replace(/^-/, "-\u2060")}`,
      );
    },
    onError: (err) => {
      const why = err instanceof ApiError ? MERGE_REFUSED[err.code ?? ""] : undefined;
      if (why) notifications.show({ color: "red", message: t(why) });
      else notifyError(err);
      reread();
    },
  });

  // A figure never breaks before its currency sign.
  function unbroken(figure: string) {
    return figure.replace(/ /g, "\u00a0");
  }

  if (whole.isError) {
    return (
      <Stack align="center" gap="sm" py="lg">
        <Text fz={14}>{t("merge.loadFailed")}</Text>
        <Button variant="default" onClick={() => void whole.refetch()}>
          {t("merge.retry")}
        </Button>
      </Stack>
    );
  }
  if (!pair || !picks) {
    return (
      <Center h={160}>
        <Loader size="sm" />
      </Center>
    );
  }

  const text = (r: MergeRow, f: MergeField): string => {
    switch (f) {
      case "date":
        return fmtDate(r.date);
      case "payee":
        return r.payeeName || "—";
      case "category":
        return r.categoryName || t("filters.uncategorised");
      case "memo":
        return r.memo.trim() || "—";
      case "vehicle":
        return r.vehicleId == null
          ? "—"
          : (vehicles.data?.find((v) => v.id === r.vehicleId)?.name ??
              (vehicles.isPending ? "…" : "?"));
      case "info":
        return r.info.trim() || "—";
      case "paymentMode":
        return r.paymentMode ? t(`paymentModes.${r.paymentMode}`) : "—";
      case "tags":
        return r.tags.length > 0 ? r.tags.join(", ") : "—";
      case "status":
        return t(`status.${r.status}`);
      case "amount":
        return unbroken(formatMinor(r.amount, fmt));
    }
  };
  const origin = (r: MergeRow) =>
    !r.importRef ? "hand" : r.importRef.startsWith("mail:") ? "mail" : "bank";
  const result = mergedRow(pair, picks);
  const amountsDiffer = pair[0].amount !== pair[1].amount;

  // The amounts, each figure whole and in the attention colour, inside the
  // one sentence that names them.
  const amountsLine = () => {
    const [before, mid, after] = t("merge.amountsDiffer", { a: "%%A%%", b: "%%B%%" }).split(
      /%%[AB]%%/,
    );
    const figure = (minor: number) => (
      <Text span inherit c="var(--cb-attention)" fw={500} style={{ whiteSpace: "nowrap" }}>
        {unbroken(formatMinor(minor, fmt))}
      </Text>
    );
    return (
      <Text fz={13} c="dimmed" mt={12} data-testid="merge-amounts-differ" data-cb-sensitive>
        {before}
        {figure(pair[0].amount)}
        {mid}
        {figure(pair[1].amount)}
        {after}
      </Text>
    );
  };
  const uncategorised = !result.categoryName;

  return (
    <Stack gap={0}>
      <Text fz={14} c="dimmed" mb={16}>
        {t("merge.lead", { account: accountName })}
      </Text>
      <Box
        style={{
          display: "grid",
          gridTemplateColumns: phone
            ? "minmax(0, 1fr) minmax(0, 1fr)"
            : "112px minmax(0, 1fr) minmax(0, 1fr)",
          gap: "8px 12px",
        }}
      >
        {!phone && <div />}
        {pair.map((r, i) => (
          <Box key={r.id}>
            <Text fz={13} fw={500}>
              {i + 1} · {t(`merge.origin.${origin(r)}`)}
            </Text>
            <Text fz={12} c="dimmed">
              {t("merge.added", { date: fmtDate(r.createdAt) })}
            </Text>
          </Box>
        ))}
        {shownFields(pair).map((f) => {
          const same = sameField(pair, f);
          const locked = lockedField(pair, f);
          const label = t(FIELD_LABEL[f]);
          const value = (r: MergeRow, dim = false) => (
            <Text
              fz={14}
              lh={1.35}
              c={dim ? "dimmed" : f === "amount" ? amountColor(r.amount) : undefined}
              style={{ overflowWrap: "anywhere" }}
              data-cb-sensitive={f === "amount" || undefined}
            >
              {text(r, f)}
            </Text>
          );
          return (
            <Fragment key={f}>
              <Text
                fz={13}
                c="dimmed"
                style={{
                  alignSelf: "center",
                  ...(phone ? { gridColumn: "1 / -1", marginTop: 8 } : {}),
                }}
              >
                {label}
              </Text>
              {same ? (
                // The same in both rows: nothing to choose.
                <Group gap={8} px={12} py={8} style={{ gridColumn: "span 2" }}>
                  {value(pair[0], true)}
                  <Text fz={13} c="dimmed">
                    · {t("merge.same")}
                  </Text>
                </Group>
              ) : locked ? (
                <Group gap={8} px={12} py={8} style={{ gridColumn: "span 2" }}>
                  <IconLock size={14} color="var(--mantine-color-dimmed)" aria-hidden />
                  {value(pair[picks[f]])}
                  <Text fz={13} c="dimmed">
                    · {t(f === "status" ? "merge.lockedStatus" : "merge.lockedRow")}
                  </Text>
                </Group>
              ) : (
                <Box
                  role="radiogroup"
                  aria-label={label}
                  style={{
                    gridColumn: "span 2",
                    display: "grid",
                    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
                    gap: 12,
                  }}
                >
                  {pair.map((r, i) => {
                    const checked = picks[f] === i;
                    return (
                      <Radio.Card
                        key={r.id}
                        name={`merge-${f}`}
                        value={String(i)}
                        checked={checked}
                        tabIndex={rovingTab(checked, true, i === 0)}
                        aria-label={`${i + 1} · ${label}: ${text(r, f)}`}
                        onClick={() => setChosen((c) => ({ ...c, ...choose(pair, f, i as Side) }))}
                        p="8px 12px"
                        radius={INNER_RADIUS}
                        bg={checked ? "var(--mantine-primary-color-light)" : undefined}
                      >
                        <Group gap={8} wrap="nowrap" align="center">
                          <Radio.Indicator size="xs" style={ringStyle(checked)} />
                          {/* On a phone the column heads scroll away: the card
                              says which row it is. */}
                          {phone && (
                            <Text fz={12} c="dimmed" aria-hidden>
                              {i + 1}
                            </Text>
                          )}
                          {value(r)}
                        </Group>
                      </Radio.Card>
                    );
                  })}
                </Box>
              )}
              {f === "vehicle" && fuelTogether(pair) && (
                <Text fz={12} c="dimmed" style={{ gridColumn: phone ? "1 / -1" : "2 / -1" }}>
                  {t("merge.fuelTogether")}
                </Text>
              )}
            </Fragment>
          );
        })}
      </Box>
      {amountsDiffer && amountsLine()}

      <Box
        mt={16}
        pt={12}
        style={{ borderTop: "1px solid var(--mantine-color-default-border)" }}
        data-testid="merge-result"
      >
        <Text fz={12} fw={500} c="dimmed" mb={8}>
          {t("merge.result")}
        </Text>
        {/* The row as the register will draw it: its columns, type and height. */}
        {/* It scrolls sideways when it is wider than the dialog: with the keyboard too. */}
        <Box
          tabIndex={0}
          role="group"
          aria-label={t("merge.result")}
          style={{
            overflowX: "auto",
            background: "var(--cb-ledger-surface)",
            border: "1px solid var(--cb-ledger-border)",
            borderRadius: INNER_RADIUS,
          }}
        >
          <Box
            style={{
              display: "grid",
              gridTemplateColumns: PREVIEW_COLUMNS,
              gap: ROW_GAP,
              alignItems: "center",
              padding: `0 ${BAND_INSET}px`,
              height: result.memo || uncategorised ? ROW_HEIGHT_WITH_SUB : ROW_HEIGHT,
              minWidth: "max-content",
            }}
          >
            <Text fz={ROW_TYPE.date.fz} style={{ whiteSpace: "nowrap" }}>
              {fmtDate(result.date)}
            </Text>
            <LeadCell
              lead={result.payeeName}
              sub={
                // As the register's: the memo, else that it needs a category.
                result.memo
                  ? { text: result.memo }
                  : uncategorised
                    ? { text: t("register.needsCategory"), attention: true }
                    : undefined
              }
            />
            <CategoryCell
              name={result.categoryName ?? t("filters.uncategorised")}
              uncategorised={uncategorised}
            />
            <Group gap={4} wrap="nowrap">
              <Badge variant="light" tt="none" color={STATUS_COLORS[result.status] ?? "gray"}>
                {t(`status.${result.status}`)}
              </Badge>
              {result.status === 2 && <IconLock size={12} opacity={0.5} />}
            </Group>
            <Text
              size="sm"
              ta="right"
              c={amountColor(result.amount)}
              data-cb-sensitive
              style={{ whiteSpace: "nowrap" }}
            >
              {formatMinor(result.amount, fmt)}
            </Text>
          </Box>
        </Box>
        {origin(pair[0]) === "bank" && (
          <Text fz={12} c="dimmed" mt={8}>
            {t("merge.keepsRef")}
          </Text>
        )}
      </Box>

      <Foot>
        <Button variant="default" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button loading={merge.isPending} onClick={() => merge.mutate()}>
          {t("merge.action")}
        </Button>
      </Foot>
    </Stack>
  );
}
