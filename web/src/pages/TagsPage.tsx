import { Button, Stack } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { IconFilter, IconPlus, IconTags } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  deleteTag,
  getTagActivity,
  listCategories,
  listTagsWithCounts,
  mergeTag,
  type TagInfo,
} from "../api/client";
import { useConfirm } from "../components/confirmContext";
import { EmptyState } from "../components/EmptyState";
import { FilterChip, ListToolbar, NoMatch } from "../components/ListFrame";
import { PageHeader } from "../components/PageHeader";
import { findInList } from "../components/phoneBarSpec";
import { PhoneChoiceSheet } from "../components/PhoneChoiceSheet";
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
  type Sort,
} from "./tags/tagList";
import classes from "./tags/tags.module.css";
import { TagSheet } from "./tags/TagSheet";
import { TagPhoneList, TagTable } from "./tags/TagTable";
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
 * Tags (#556): every tag with what it held over the last twelve months and the
 * categories its transactions were mostly in. A tag opens in the sheet beside
 * the page, where it is renamed; Add makes one before any transaction has it.
 */
export function TagsPage() {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const { currentWallet } = useWallet();
  const walletId = currentWallet?.id ?? 0;
  const phone = useMediaQuery("(max-width: 47.99em)") ?? false;
  const today = useToday();
  const day = useDayMonth(today);
  const { from, to } = useMemo(() => lastTwelveMonths(today), [today]);

  const tagsQuery = useQuery({
    queryKey: ["tagsManage", walletId],
    queryFn: () => listTagsWithCounts(walletId),
    enabled: walletId > 0,
  });
  const categoriesQuery = useQuery({
    queryKey: ["categories", walletId],
    queryFn: () => listCategories(walletId),
    enabled: walletId > 0,
  });
  const activityQuery = useQuery({
    queryKey: ["tag-activity", walletId, from, to],
    queryFn: () => getTagActivity(walletId, from, to),
    enabled: walletId > 0,
  });
  const tags = useMemo(() => tagsQuery.data ?? [], [tagsQuery.data]);
  const rows = useMemo(
    () => buildRows(tags, activityQuery.data?.tags ?? [], categoriesQuery.data ?? []),
    [tags, activityQuery.data, categoriesQuery.data],
  );
  const format = useMemo(() => {
    const fmt = activityQuery.data?.currency ?? PLAIN;
    return (amount: number) => formatMinor(amount, fmt);
  }, [activityQuery.data]);

  const [search, setSearch] = useState("");
  const [unusedOnly, setUnusedOnly] = useState(false);
  const [sort, setSort] = useState<Sort>(DEFAULT_SORT);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const unusedCount = rows.filter(isUnused).length;
  const shown = useMemo(
    () => arrange(rows, { query: search, unusedOnly: unusedOnly && unusedCount > 0 }, sort),
    [rows, search, unusedOnly, unusedCount, sort],
  );

  // "tags" is the entry sheet's list of names to suggest.
  const invalidate = () => {
    for (const key of ["tagsManage", "tags", "tag-activity"])
      void qc.invalidateQueries({ queryKey: [key, walletId] });
  };
  const onError = (err: unknown) => notifyError(err);

  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<TagInfo | null>(null);
  const [mergeFrom, setMergeFrom] = useState<TagInfo | null>(null);

  const remove = useMutation({
    mutationFn: (id: number) => deleteTag(walletId, id),
    onSuccess: invalidate,
    onError,
  });

  const actions = {
    onOpen: (tag: TagInfo) => {
      setEditing(tag);
      setSheetOpen(true);
    },
    onMerge: (tag: TagInfo) => {
      setSheetOpen(false);
      setMergeFrom(tag);
    },
    onDelete: (tag: TagInfo) => void askDelete(tag),
  };
  const askDelete = async (tag: TagInfo) => {
    setSheetOpen(false);
    const ok = await confirm({
      title: t("tags.confirmDeleteTitle", { name: tag.name }),
      body: t("tags.confirmDeleteBody"),
      confirmLabel: t("tags.delete"),
      danger: true,
    });
    if (ok) remove.mutate(tag.id);
  };

  if (!currentWallet) return null;

  // One button, shown in the header or in the empty state — never both.
  const openAdd = () => {
    setEditing(null);
    setSheetOpen(true);
  };
  const addButton = (
    <Button leftSection={<IconPlus size={16} />} data-tour="list-add" onClick={openAdd}>
      {t("tags.add")}
    </Button>
  );
  const chip = unusedCount > 0 && (
    <FilterChip
      on={unusedOnly}
      onToggle={() => setUnusedOnly((v) => !v)}
      label={phone ? t("tags.filter.unusedShort") : t("tags.filter.unused")}
      count={unusedCount}
    />
  );

  // A phone's Filters (#925): Unused in 12 months, and the order, each from
  // the column's first direction.
  const unusedOn = unusedOnly && unusedCount > 0;
  const sortLabels = {
    amount: t("tags.col.amount"),
    name: t("tags.col.tag"),
    count: t("tags.col.transactions"),
    last: t("tags.col.lastUsed"),
  };
  const on = [
    unusedOn && t("tags.filter.unused"),
    `${t(`listPhone.sorted.${sort.key}`)}, ${t(sort.desc ? "listPhone.desc" : "listPhone.asc")}`,
  ]
    .filter(Boolean)
    .join(" · ");

  const tableProps = { rows: shown, format, day, actions };
  const editingRow = editing ? (rows.find((r) => r.tag.id === editing.id) ?? null) : null;

  return (
    <Stack className={classes.page} gap="md">
      <PageHeader
        title={t("tags.title")}
        tour="tags"
        hint={t("tags.hint")}
        main={tags.length > 0 ? addButton : undefined}
        bar={{
          main: {
            label: t("tags.add"),
            short: t("transactions.addShort"),
            icon: IconPlus,
            onClick: openAdd,
            tour: "list-add",
          },
          search: tags.length > 0 ? findInList(t("tags.find"), t("phoneBar.find")) : undefined,
          filters:
            tags.length > 0
              ? {
                  label: t("filters.section"),
                  icon: IconFilter,
                  count: (unusedOn ? 1 : 0) + (sort.key === DEFAULT_SORT.key ? 0 : 1),
                  open: filtersOpen,
                  onClick: () => setFiltersOpen((o) => !o),
                }
              : undefined,
        }}
      />

      {tags.length === 0 && tagsQuery.isSuccess && (
        <EmptyState
          icon={IconTags}
          message={t("tags.empty")}
          hint={t("tags.emptyHint")}
          action={addButton}
        />
      )}

      {tags.length > 0 && (
        <>
          <ListToolbar
            find={t("tags.find")}
            query={search}
            onQuery={setSearch}
            filters={chip}
            period={t("tags.period")}
            on={on}
            phone={phone}
          />
          {shown.length === 0 ? (
            <NoMatch onClear={search ? () => setSearch("") : undefined}>
              {t("tags.noMatch")}
            </NoMatch>
          ) : phone ? (
            <TagPhoneList {...tableProps} />
          ) : (
            <TagTable {...tableProps} sort={sort} onSort={setSort} />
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
            ...(unusedCount > 0 ? [{ value: "unused", label: t("tags.filter.unused") }] : []),
          ]}
          value={unusedOn ? "unused" : "all"}
          onChange={(v) => setUnusedOnly(v === "unused")}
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
      <TagSheet
        opened={sheetOpen}
        onClose={() => setSheetOpen(false)}
        walletId={walletId}
        editing={editing}
        row={editingRow}
        others={tags.filter((x) => x.id !== editing?.id).map((x) => x.name)}
        format={format}
        day={day}
        onSaved={invalidate}
        onMerge={actions.onMerge}
        onDelete={actions.onDelete}
      />
      <MergeModal
        key={`merge-${mergeFrom?.id ?? "none"}`}
        title={t("tags.mergeTitle")}
        source={mergeFrom}
        options={tags
          .filter((x) => x.id !== mergeFrom?.id)
          .map((x) => ({ value: String(x.id), label: x.name }))}
        onClose={() => setMergeFrom(null)}
        onMerge={(targetId) =>
          mergeTag(walletId, mergeFrom!.id, targetId)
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
