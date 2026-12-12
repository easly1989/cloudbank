import { Button, Stack } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import { IconFilter, IconPlus, IconSparkles, IconUsers } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  AI_SETTINGS_KEY,
  deletePayee,
  getAISettings,
  getPayeeActivity,
  listCategories,
  listPayees,
  mergePayee,
  payeeCleanupKey,
  proposePayeeCleanup,
  updatePayee,
  type CleanupProposal,
  type Payee,
} from "../api/client";
import { useAskPastLimit } from "../components/aiLimit";
import { useConfirm } from "../components/confirmContext";
import { EmptyState } from "../components/EmptyState";
import { FilterChip, ListToolbar, NoMatch } from "../components/ListFrame";
import { PageHeader } from "../components/PageHeader";
import { findInList } from "../components/phoneBarSpec";
import { PhoneChoiceSheet } from "../components/PhoneChoiceSheet";
import { aiFeatureOn } from "../components/proposalData";
import { formatMinor, type MoneyFormat } from "../money";
import { useToday } from "../useToday";
import { useWallet } from "../wallet/WalletProvider";
import { MergeModal } from "./categories/CategoryModals";
import { lastTwelveMonths } from "./categories/categoryTree";
import { useDayMonth } from "./categories/labels";
import {
  arrange,
  buildRows,
  DEFAULT_SORT,
  firstDirection,
  isUnused,
  type PayeeRow,
  type Sort,
} from "./payees/payeeList";
import { PayeeCleanupBar, PayeeCleanupBox } from "./payees/PayeeCleanup";
import classes from "./payees/payees.module.css";
import { PayeeSheet } from "./payees/PayeeSheet";
import { PayeePhoneList, PayeeTable } from "./payees/PayeeTable";
import { notifyError } from "../notifyError";

/** Plain two-decimal numbers, for a wallet with no base currency yet. */
const PLAIN: MoneyFormat = {
  fracDigits: 2,
  decimalChar: ".",
  groupChar: ",",
  symbol: "",
  symbolPrefix: false,
};

/**
 * Payees (#554): every payee with what it held over the last twelve months,
 * its default category and, while it has none, the one it usually gets, which
 * one click makes its default. A payee opens in the sheet beside the page.
 */
export function PayeesPage() {
  const { t, i18n } = useTranslation();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const { currentWallet } = useWallet();
  const walletId = currentWallet?.id ?? 0;
  const phone = useMediaQuery("(max-width: 47.99em)") ?? false;
  const today = useToday();
  const day = useDayMonth(today);
  const { from, to } = useMemo(() => lastTwelveMonths(today), [today]);

  const payeesQuery = useQuery({
    queryKey: ["payees", walletId],
    queryFn: () => listPayees(walletId),
    enabled: walletId > 0,
  });
  const categoriesQuery = useQuery({
    queryKey: ["categories", walletId],
    queryFn: () => listCategories(walletId),
    enabled: walletId > 0,
  });
  const activityQuery = useQuery({
    queryKey: ["payee-activity", walletId, from, to],
    queryFn: () => getPayeeActivity(walletId, from, to),
    enabled: walletId > 0,
  });
  const payees = useMemo(() => payeesQuery.data ?? [], [payeesQuery.data]);
  const categories = useMemo(() => categoriesQuery.data ?? [], [categoriesQuery.data]);
  const rows = useMemo(
    () => buildRows(payees, activityQuery.data?.payees ?? [], categories),
    [payees, activityQuery.data, categories],
  );
  const format = useMemo(() => {
    const fmt = activityQuery.data?.currency ?? PLAIN;
    return (amount: number) => formatMinor(amount, fmt);
  }, [activityQuery.data]);

  const [search, setSearch] = useState("");
  const [noDefault, setNoDefault] = useState(false);
  const [unusedOnly, setUnusedOnly] = useState(false);
  const [sort, setSort] = useState<Sort>(DEFAULT_SORT);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const noDefaultCount = rows.filter((r) => !r.defaultCategory).length;
  const unusedCount = rows.filter(isUnused).length;
  const shown = useMemo(
    () =>
      arrange(
        rows,
        {
          query: search,
          noDefault: noDefault && noDefaultCount > 0,
          unusedOnly: unusedOnly && unusedCount > 0,
        },
        sort,
      ),
    [rows, search, noDefault, noDefaultCount, unusedOnly, unusedCount, sort],
  );

  const invalidate = () => {
    for (const key of ["payees", "payee-activity"])
      void qc.invalidateQueries({ queryKey: [key, walletId] });
  };
  const onError = (err: unknown) => notifyError(err);

  // The AI's cleanup (#708): names, merges and rules touch these lists too.
  const aiSettings = useQuery({ queryKey: AI_SETTINGS_KEY, queryFn: getAISettings });
  const cleanupOn = aiFeatureOn(aiSettings.data, walletId, "payees");
  const askPastLimit = useAskPastLimit();
  const [cleanup, setCleanup] = useState<{ groups: CleanupProposal[]; madeOn: string } | null>(
    null,
  );
  const propose = useMutation({
    mutationFn: () => askPastLimit((ok) => proposePayeeCleanup(walletId, ok)),
    onSuccess: (res) => {
      if (!res) return;
      if (res.groups.length === 0)
        notifications.show({ message: t("payees.cleanup.none"), autoClose: 2400 });
      else
        setCleanup({
          groups: res.groups,
          madeOn: new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "long" }).format(
            new Date(),
          ),
        });
    },
    onError,
  });
  const cleaned = () => {
    setCleanup(null);
    for (const key of ["payees", "payee-activity", "assignments", "templates"])
      void qc.invalidateQueries({ queryKey: [key, walletId] });
    void qc.invalidateQueries({ queryKey: payeeCleanupKey(walletId) });
  };

  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<Payee | null>(null);
  const [mergeFrom, setMergeFrom] = useState<Payee | null>(null);

  const remove = useMutation({
    mutationFn: (id: number) => deletePayee(walletId, id),
    onSuccess: invalidate,
    onError,
  });
  // "Use it" on a row: the usual category becomes the default, the rest as is.
  const adopt = useMutation({
    mutationFn: (r: PayeeRow) =>
      updatePayee(walletId, r.payee.id, {
        name: r.payee.name,
        defaultCategoryId: r.suggested!.id,
        defaultPaymentMode: r.payee.defaultPaymentMode ?? null,
      }),
    onSuccess: invalidate,
    onError,
  });

  const actions = {
    onOpen: (p: Payee) => {
      setEditing(p);
      setSheetOpen(true);
    },
    onUseSuggestion: (r: PayeeRow) => adopt.mutate(r),
    onMerge: (p: Payee) => {
      setSheetOpen(false);
      setMergeFrom(p);
    },
    onDelete: (p: Payee) => void askDelete(p),
  };
  const askDelete = async (p: Payee) => {
    setSheetOpen(false);
    const ok = await confirm({
      title: t("payees.confirmDeleteTitle", { name: p.name }),
      body: t("payees.confirmDeleteBody"),
      confirmLabel: t("payees.delete"),
      danger: true,
    });
    if (ok) remove.mutate(p.id);
  };

  if (!currentWallet) return null;

  // One button, shown in the header or in the empty state — never both.
  const openAdd = () => {
    setEditing(null);
    setSheetOpen(true);
  };
  const addButton = (
    <Button leftSection={<IconPlus size={16} />} data-tour="list-add" onClick={openAdd}>
      {t("payees.add")}
    </Button>
  );
  const chips = (noDefaultCount > 0 || unusedCount > 0) && (
    <>
      {noDefaultCount > 0 && (
        <FilterChip
          on={noDefault}
          onToggle={() => setNoDefault((v) => !v)}
          label={t("payees.filter.noDefault")}
          count={noDefaultCount}
        />
      )}
      {unusedCount > 0 && (
        <FilterChip
          on={unusedOnly}
          onToggle={() => setUnusedOnly((v) => !v)}
          label={phone ? t("payees.filter.unusedShort") : t("payees.filter.unused")}
          count={unusedCount}
        />
      )}
    </>
  );

  // A phone's Filters (#925): one Show choice over the two filters, and the
  // order, each from the column's first direction.
  const show =
    noDefault && noDefaultCount > 0
      ? "noDefault"
      : unusedOnly && unusedCount > 0
        ? "unused"
        : "all";
  const showLabel: Record<string, string> = {
    noDefault: t("payees.filter.noDefault"),
    unused: t("payees.filter.unused"),
  };
  const sortLabels = {
    amount: t("payees.col.amount"),
    name: t("payees.col.payee"),
    count: t("payees.col.transactions"),
    last: t("payees.col.lastUsed"),
  };
  const on = [
    showLabel[show],
    `${t(`listPhone.sorted.${sort.key}`)}, ${t(sort.desc ? "listPhone.desc" : "listPhone.asc")}`,
  ]
    .filter(Boolean)
    .join(" · ");

  const tableProps = { rows: shown, categories, format, day, actions };
  const editingRow = editing ? (rows.find((r) => r.payee.id === editing.id) ?? null) : null;

  return (
    <Stack className={classes.page} gap="md">
      <PageHeader
        title={t("payees.title")}
        tour="payees"
        hint={t("payees.hint")}
        actions={
          payees.length > 0 && cleanupOn ? (
            <>
              {cleanupOn && (
                <Button
                  variant="light"
                  leftSection={<IconSparkles size={15} />}
                  loading={propose.isPending}
                  disabled={cleanup !== null}
                  onClick={() => propose.mutate()}
                >
                  {t("payees.cleanup.button")}
                </Button>
              )}
            </>
          ) : undefined
        }
        main={payees.length > 0 ? addButton : undefined}
        bar={{
          main: {
            label: t("payees.add"),
            short: t("transactions.addShort"),
            icon: IconPlus,
            onClick: openAdd,
            tour: "list-add",
          },
          search: payees.length > 0 ? findInList(t("payees.find"), t("phoneBar.find")) : undefined,
          filters:
            payees.length > 0
              ? {
                  label: t("filters.section"),
                  icon: IconFilter,
                  count: (show === "all" ? 0 : 1) + (sort.key === DEFAULT_SORT.key ? 0 : 1),
                  open: filtersOpen,
                  onClick: () => setFiltersOpen((o) => !o),
                }
              : undefined,
          more: [
            payees.length > 0 &&
              cleanupOn && {
                label: t("payees.cleanup.button"),
                icon: IconSparkles,
                onClick: () => propose.mutate(),
                disabled: propose.isPending || cleanup !== null,
              },
          ],
        }}
      />

      {cleanup ? (
        <PayeeCleanupBox
          walletId={walletId}
          groups={cleanup.groups}
          madeOn={cleanup.madeOn}
          payees={payees}
          phone={phone}
          onDone={cleaned}
          onCancel={() => setCleanup(null)}
        />
      ) : (
        <PayeeCleanupBar walletId={walletId} onUndone={cleaned} />
      )}

      {payees.length === 0 && payeesQuery.isSuccess && (
        <EmptyState
          icon={IconUsers}
          message={t("payees.empty")}
          hint={t("payees.emptyHint")}
          action={addButton}
        />
      )}

      {payees.length > 0 && (
        <>
          <ListToolbar
            find={t("payees.find")}
            query={search}
            onQuery={setSearch}
            filters={chips}
            period={t("payees.period")}
            on={on}
            phone={phone}
          />
          {shown.length === 0 ? (
            <NoMatch onClear={search ? () => setSearch("") : undefined}>
              {t("payees.noMatch")}
            </NoMatch>
          ) : phone ? (
            <PayeePhoneList {...tableProps} />
          ) : (
            <PayeeTable {...tableProps} sort={sort} onSort={setSort} />
          )}
        </>
      )}

      {phone && (
        <PhoneChoiceSheet
          opened={filtersOpen}
          onClose={() => setFiltersOpen(false)}
          title={t("listPhone.show")}
          options={[
            { value: "all", label: t("listPhone.all") },
            ...(noDefaultCount > 0 ? [{ value: "noDefault", label: showLabel.noDefault }] : []),
            ...(unusedCount > 0 ? [{ value: "unused", label: showLabel.unused }] : []),
          ]}
          value={show}
          onChange={(v) => {
            setNoDefault(v === "noDefault");
            setUnusedOnly(v === "unused");
          }}
          then={{
            title: t("listPhone.sort"),
            options: Object.entries(sortLabels).map(([value, label]) => ({ value, label })),
            value: sort.key,
            // The order in force again turns it round.
            onChange: (v) =>
              setSort(
                v === sort.key ? { ...sort, desc: !sort.desc } : firstDirection(v as Sort["key"]),
              ),
          }}
        />
      )}
      <PayeeSheet
        opened={sheetOpen}
        onClose={() => setSheetOpen(false)}
        walletId={walletId}
        editing={editing}
        row={editingRow}
        categories={categories}
        others={payees.filter((p) => p.id !== editing?.id).map((p) => p.name)}
        format={format}
        day={day}
        onSaved={invalidate}
        onMerge={actions.onMerge}
        onDelete={actions.onDelete}
      />
      <MergeModal
        key={`merge-${mergeFrom?.id ?? "none"}`}
        title={t("payees.mergeTitle")}
        source={mergeFrom}
        options={payees
          .filter((p) => p.id !== mergeFrom?.id)
          .map((p) => ({ value: String(p.id), label: p.name }))}
        onClose={() => setMergeFrom(null)}
        onMerge={(targetId) =>
          mergePayee(walletId, mergeFrom!.id, targetId)
            .then(() => {
              setMergeFrom(null);
              invalidate();
            })
            .catch(onError)
        }
      />
    </Stack>
  );
}
