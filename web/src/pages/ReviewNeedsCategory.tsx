import { Box, Button, Card, Checkbox, Group, Select, Stack, Text } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import { IconHistory, IconSparkles } from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { useRef } from "react";
import { useTranslation } from "react-i18next";

import {
  type Account,
  type ReviewTxn,
  bulkCategorizeTransactions,
  bulkEditTransactions,
  createPayee,
  type Payee,
} from "../api/client";
import aiClasses from "../components/AiBox.module.css";
import { CreatableSelect } from "../components/CreatableSelect";
import { useCreateFromSheet } from "../components/useCreateFromSheet";
import { useDateFormat } from "../dates";
import { formatMinor, type MoneyFormat } from "../money";
import { notifyError } from "../notifyError";
import { sensitive } from "../privacy";
import { amountColor } from "../amountTone";
import { rowClick, rowMouseDown } from "../rowSelect";
import { sameName } from "../sameName";
import type { CategoryProposals, Draft } from "./reviewProposals";
import reg from "./RegisterPhone.module.css";
import rv from "./ReviewPhone.module.css";

// Review's rows that need a category (#486), and the bulk categorisation of
// #706: "Propose categories" fills a payee and a category in where it can,
// from history first and the AI for the rest; each proposed row has a box,
// stays editable, and nothing is saved until Confirm. A row without a proposal
// saves as soon as it is picked, as it always has.

type Option = { value: string; label: string };

const ROW_RULE = "1px solid var(--mantine-color-default-border)";

function Mark({ draft }: { draft?: Draft }) {
  const { t } = useTranslation();
  const small = { fz: 11.5, c: "dimmed" } as const;
  if (!draft) return <Text {...small}>{t("review.propose.noPayee")}</Text>;
  if (draft.categoryId === null) return <Text {...small}>{t("review.propose.noCategory")}</Text>;
  if (draft.source === "history")
    return (
      <Group gap={4} wrap="nowrap">
        <IconHistory size={13} color="var(--mantine-color-dimmed)" aria-hidden />
        <Text {...small}>{t("review.propose.fromHistory")}</Text>
      </Group>
    );
  return (
    <Group gap={4} wrap="nowrap">
      <IconSparkles size={13} color="var(--cb-ai-a)" aria-hidden />
      <span className={aiClasses.label} style={{ fontSize: 11.5 }}>
        {t("review.propose.ai")}
      </span>
    </Group>
  );
}

export function ReviewNeedsCategory({
  walletId,
  needs,
  accountById,
  fmtFor,
  categoryOptions,
  payeeOptions,
  onChanged,
  proposals,
}: {
  walletId: number;
  needs: ReviewTxn[];
  accountById: Map<number, Account>;
  fmtFor: (acc?: Account) => MoneyFormat;
  categoryOptions: Option[];
  payeeOptions: Option[];
  onChanged: () => void;
  proposals: CategoryProposals;
}) {
  const { t } = useTranslation();
  const fmtDate = useDateFormat();
  // Side by side on a desktop; on a phone the pickers go underneath.
  const phone = useMediaQuery("(max-width: 47.99em)");
  const { aiOn, drafts, setDrafts, madeOn, none, propose } = proposals;
  const shown = needs.filter((r) => drafts?.has(r.id));
  const picked = shown.filter((r) => drafts?.get(r.id)?.picked && drafts.get(r.id)?.categoryId);
  const proposing = shown.length > 0;

  // A payee typed here that does not exist yet is created, as in the entry
  // sheet (#792).
  const createFromSheet = useCreateFromSheet(walletId, undefined);
  const payeeNames = payeeOptions.map((o) => o.label);
  const addPayee = (name: string) =>
    createFromSheet<Payee>(
      "payees",
      () => createPayee(walletId, { name }),
      (list) => list.find((p) => sameName(p.name, name)),
    );

  const rowAnchor = useRef<number | null>(null); // a transaction id
  const edit = (id: number, patch: Partial<Draft>) =>
    setDrafts((m) => {
      const d = m?.get(id);
      if (!m || !d) return m;
      return new Map(m).set(id, { ...d, ...patch });
    });

  const confirmPicked = useMutation({
    mutationFn: () =>
      bulkCategorizeTransactions(
        walletId,
        picked.map((r) => {
          const d = drafts!.get(r.id)!;
          return { id: r.id, categoryId: d.categoryId!, payeeId: d.payeeId ?? undefined };
        }),
      ),
    onSuccess: (res) => {
      notifications.show({
        color: "green",
        message: t("review.propose.done", { count: res.updated }),
        autoClose: 1600,
      });
      setDrafts((m) => {
        if (!m) return m;
        const n = new Map(m);
        for (const r of picked) n.delete(r.id);
        return n;
      });
      onChanged();
    },
    onError: notifyError,
  });

  // A row without a proposal saves at once, as before #706.
  const save = useMutation({
    mutationFn: (v: { id: number; field: "category" | "payee"; value: number }) =>
      bulkEditTransactions(walletId, [v.id], v.field, v.value),
    onSuccess: onChanged,
    onError: notifyError,
  });

  const counts = { history: 0, ai: 0 };
  for (const r of shown) {
    const d = drafts!.get(r.id)!;
    if (d.categoryId !== null) counts[d.source]++;
  }
  const allPicked = picked.length > 0 && picked.length === counts.history + counts.ai;

  const title = t("review.needsCategory", { count: needs.length });
  const summary = proposing && (
    <Group gap={6} wrap="nowrap">
      <IconSparkles size={14} color="var(--cb-ai-a)" aria-hidden />
      <Text fz="xs" c="dimmed">
        {t("review.propose.summary", { ...counts, date: madeOn })}
      </Text>
    </Group>
  );
  const hint = aiOn && needs.length > 0 && !proposing && (
    <Text fz="xs" c="dimmed" mt={phone ? 0 : -6}>
      {none ? t("review.propose.none") : t("review.propose.hint")}
    </Text>
  );
  const controls = proposing && (
    <Group justify="space-between" gap="xs">
      <Checkbox
        label={t("review.propose.selectAll", { n: counts.history + counts.ai })}
        checked={allPicked}
        indeterminate={!allPicked && picked.length > 0}
        onChange={() => {
          for (const r of shown) {
            if (drafts!.get(r.id)!.categoryId !== null) edit(r.id, { picked: !allPicked });
          }
        }}
      />
      <Button
        size={phone ? "md" : "xs"}
        className={phone ? rv.button : undefined}
        disabled={picked.length === 0}
        loading={confirmPicked.isPending}
        onClick={() => confirmPicked.mutate()}
      >
        {t("review.propose.confirm", { n: picked.length })}
      </Button>
    </Group>
  );
  const empty = (
    <Text c="dimmed" size="sm">
      {t("review.needsCategoryEmpty")}
    </Text>
  );

  const rows = needs.map((tx, index) => {
    const acc = accountById.get(tx.accountId);
    const d = drafts?.get(tx.id);
    const payee = d ? d.payeeId : (tx.payeeId ?? null);
    // On a phone each picker is a field with its name over it (the #824 mockup).
    const field = phone ? { classNames: { label: reg.fieldLabel } } : {};
    const pickers = (
      <>
        <CreatableSelect
          placeholder={t("transactions.payee")}
          aria-label={t("transactions.payee")}
          {...field}
          label={phone ? t("transactions.payee") : undefined}
          data={payeeOptions}
          names={payeeNames}
          createLabel={(name) => t("transactions.addPayee", { name })}
          onCreate={addPayee}
          value={payee ? String(payee) : null}
          onChange={(v) => {
            if (!v) return;
            if (d) edit(tx.id, { payeeId: Number(v) });
            else save.mutate({ id: tx.id, field: "payee", value: Number(v) });
          }}
          {...sensitive}
        />
        <Select
          placeholder={t("transactions.category")}
          aria-label={t("transactions.category")}
          {...field}
          label={phone ? t("transactions.category") : undefined}
          data={categoryOptions}
          value={d?.categoryId ? String(d.categoryId) : null}
          onChange={(v) => {
            if (!v) return;
            if (d) edit(tx.id, { categoryId: Number(v), picked: true });
            else save.mutate({ id: tx.id, field: "category", value: Number(v) });
          }}
          searchable
        />
      </>
    );
    const box =
      proposing &&
      (d && d.categoryId !== null ? (
        <Checkbox
          mt={2}
          aria-label={t("review.propose.include", {
            memo: tx.memo || fmtDate(tx.date),
          })}
          checked={d.picked}
          onChange={() => edit(tx.id, { picked: !d.picked })}
        />
      ) : (
        <span />
      ));
    // Shift/Ctrl-click picks rows with a mouse; a phone has neither, so a tap
    // in a card (its fields, their dropdowns) never toggles it.
    const pick =
      proposing && !phone
        ? {
            onMouseDown: rowMouseDown,
            onClick: (e: React.MouseEvent<HTMLElement>) => {
              // Only the rows with a proposal have a box.
              const boxed = (r: ReviewTxn) => {
                const rd = drafts?.get(r.id);
                return rd && rd.categoryId !== null ? rd : null;
              };
              const sel = rowClick(
                e,
                needs.map((r) => r.id),
                index,
                rowAnchor,
                null,
                (n) => boxed(needs[n]) !== null,
              );
              if (!sel) return;
              for (const [i, r] of needs.entries()) {
                const rd = boxed(r);
                if (!rd) continue;
                if (sel.mode === "toggle" ? i === sel.index : i >= sel.from && i <= sel.to)
                  edit(r.id, { picked: sel.mode === "toggle" ? !rd.picked : true });
              }
            },
          }
        : {};
    const memo = (
      <Text
        size="sm"
        style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
        data-cb-sensitive={!!tx.memo || undefined}
      >
        {tx.memo || t("review.noMemo")}
      </Text>
    );
    if (phone)
      // A card (#923): where it came from and the amount, the bank's whole
      // text, then the pickers in reach of the thumb.
      return (
        <div key={tx.id} data-testid="needs-category-row" className={rv.card} {...pick}>
          <div className={rv.top}>
            {box}
            <span className={rv.meta}>
              {fmtDate(tx.date)}
              {acc ? ` · ${acc.name}` : ""}
              {" · "}
              {t(tx.importRef?.startsWith("mail:") ? "review.fromMail" : "review.fromBank")}
            </span>
            <span className={rv.amount} style={{ color: amountColor(tx.amount) }} data-cb-sensitive>
              {formatMinor(tx.amount, fmtFor(acc))}
            </span>
          </div>
          {memo}
          <div className={rv.fields}>
            {pickers}
            {proposing && <Mark draft={d} />}
          </div>
        </div>
      );
    return (
      // The bank's description is what the category is chosen from, so it
      // is shown whole (#486).
      <Box
        key={tx.id}
        data-testid="needs-category-row"
        {...pick}
        style={{
          display: "grid",
          gridTemplateColumns: `${proposing ? "24px " : ""}minmax(0, 1fr) 190px 220px`,
          gap: "8px 14px",
          alignItems: "start",
          paddingTop: 12,
          borderTop: ROW_RULE,
        }}
      >
        {box}
        <div style={{ minWidth: 0 }}>
          {memo}
          <Group gap={8} wrap="nowrap">
            <Text size="xs" c="dimmed">
              {fmtDate(tx.date)}
              {acc ? ` · ${acc.name}` : ""} ·{" "}
              <span data-cb-sensitive>{formatMinor(tx.amount, fmtFor(acc))}</span>
            </Text>
            {proposing && <Mark draft={d} />}
          </Group>
        </div>
        {pickers}
      </Box>
    );
  });

  // On a phone (#923): the count as a heading, then a card per row; Propose
  // categories is the bar's middle button.
  if (phone)
    return (
      <section className={rv.section} data-tour="review-categories">
        <h2 className={rv.title}>{title}</h2>
        {summary}
        {hint}
        {controls}
        {needs.length === 0 ? empty : rows}
      </section>
    );

  return (
    <Card withBorder data-tour="review-categories">
      <Stack gap="sm">
        <Group justify="space-between" gap="xs">
          <Text fw={600}>{title}</Text>
          {summary ||
            (aiOn && needs.length > 0 && (
              <Button
                size="xs"
                variant="light"
                leftSection={<IconSparkles size={14} />}
                loading={propose.isPending}
                onClick={() => propose.mutate()}
              >
                {t("review.propose.button")}
              </Button>
            ))}
        </Group>
        {hint}
        {controls}
        {needs.length === 0 ? empty : rows}
      </Stack>
    </Card>
  );
}
