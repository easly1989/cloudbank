import {
  Card,
  Group,
  Select,
  Stack,
  Switch,
  TagsInput,
  Text,
  TextInput,
  UnstyledButton,
} from "@mantine/core";
import { type ReactNode, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Category, Payee } from "../api/client";
import { type MoneyFormat } from "../money";
import tagClasses from "../tagPills.module.css";
import { STATUSES } from "../transactionEnums";
import { useAmountParser } from "../useAmountParser";
import { type DatePreset, type Filters, type TransferFilter } from "./registerFilterModel";
import classes from "./RegisterPhone.module.css";

const PRESETS: DatePreset[] = [
  "all",
  "thisMonth",
  "thisQuarter",
  "thisYear",
  "last30",
  "last90",
  "custom",
];

function minorToInput(amount: number | null, fmt: MoneyFormat): string {
  if (amount === null) return "";
  const neg = amount < 0;
  const s = String(Math.abs(amount)).padStart(fmt.fracDigits + 1, "0");
  const intPart = s.slice(0, s.length - fmt.fracDigits) || "0";
  const frac = fmt.fracDigits > 0 ? fmt.decimalChar + s.slice(s.length - fmt.fracDigits) : "";
  return (neg ? "-" : "") + intPart + frac;
}

export function RegisterFilters({
  filters,
  onChange,
  payees,
  categories,
  tags,
  fmt,
  dates = true,
  stacked = false,
  sheet = false,
  findFirst = false,
}: {
  filters: Filters;
  onChange: (f: Filters) => void;
  payees: Payee[];
  categories: Category[];
  tags: string[];
  fmt: MoneyFormat;
  /** The date range. The reports leave it out: their period bar sets it. */
  dates?: boolean;
  /** One field per line, each as wide as the column: the register's side
      panel. The reports keep them in a wrapping row. */
  stacked?: boolean;
  /** The phone's sheet (#921, the #824 mockup): one field per row, the date
      range, status and transfers as choices to tap. */
  sheet?: boolean;
  /** The sheet opened from Search: its search field takes the focus. */
  findFirst?: boolean;
}) {
  const { t } = useTranslation();
  const parseAmount = useAmountParser();
  const fd = fmt.fracDigits;
  const dc = fmt.decimalChar;

  // Free-text/amount inputs keep a local draft so typing is smooth; they sync
  // down when the filters change externally (e.g. Clear).
  const [text, setText] = useState(filters.text);
  const [amin, setAmin] = useState(minorToInput(filters.amountMin, fmt));
  const [amax, setAmax] = useState(minorToInput(filters.amountMax, fmt));
  // Adopted during render rather than in an effect, and one field at a time:
  // clearing the text filter must not throw away an amount the reader is in the
  // middle of typing.
  const [seenText, setSeenText] = useState(filters.text);
  if (filters.text !== seenText) {
    setSeenText(filters.text);
    setText(filters.text);
  }
  const [seenMin, setSeenMin] = useState(filters.amountMin);
  if (filters.amountMin !== seenMin) {
    setSeenMin(filters.amountMin);
    setAmin(minorToInput(filters.amountMin, fmt));
  }
  const [seenMax, setSeenMax] = useState(filters.amountMax);
  if (filters.amountMax !== seenMax) {
    setSeenMax(filters.amountMax);
    setAmax(minorToInput(filters.amountMax, fmt));
  }

  const categoryOptions = useMemo(
    () =>
      categories.map((c) => ({
        value: String(c.id),
        label: c.parentId
          ? `   ${categories.find((p) => p.id === c.parentId)?.name ?? ""} › ${c.name}`
          : c.name,
      })),
    [categories],
  );

  const amountToMinor = (v: string) => (v.trim() === "" ? null : parseAmount(v, fd, dc));
  // In the panel every field takes the column's width; in a row each keeps its own.
  const w = (width: number) => (stacked ? "100%" : width);

  const transferOptions: { value: TransferFilter; label: string }[] = [
    { value: "all", label: t("filters.transfersAll") },
    { value: "only", label: t("filters.transfersOnly") },
    { value: "none", label: t("filters.transfersNone") },
  ];

  if (sheet) {
    const field = { classNames: { root: classes.field, label: classes.fieldLabel } };
    return (
      <div>
        {dates && (
          <Choices label={t("filters.dateRange")}>
            {PRESETS.map((p) => (
              <Choice
                key={p}
                pressed={filters.preset === p}
                onClick={() => onChange({ ...filters, preset: p })}
              >
                {t(`filters.presets.${p}`)}
              </Choice>
            ))}
          </Choices>
        )}
        {dates && filters.preset === "custom" && (
          <div className={classes.two}>
            <TextInput
              {...field}
              type="date"
              label={t("filters.from")}
              value={filters.from}
              onChange={(e) => onChange({ ...filters, from: e.currentTarget.value })}
            />
            <TextInput
              {...field}
              type="date"
              label={t("filters.to")}
              value={filters.to}
              onChange={(e) => onChange({ ...filters, to: e.currentTarget.value })}
            />
          </div>
        )}
        <Choices label={t("transactions.status")}>
          {STATUSES.map((st) => (
            <Choice
              key={st}
              pressed={filters.status === st}
              // Pressed again, it lets go: any status.
              onClick={() => onChange({ ...filters, status: filters.status === st ? null : st })}
            >
              {t(`status.${st}`)}
            </Choice>
          ))}
        </Choices>
        <Select
          {...field}
          label={t("transactions.payee")}
          data={payees.map((p) => ({ value: String(p.id), label: p.name }))}
          value={filters.payeeId === null ? null : String(filters.payeeId)}
          onChange={(v) => onChange({ ...filters, payeeId: v === null ? null : Number(v) })}
          clearable
          searchable
        />
        <Select
          {...field}
          label={t("transactions.category")}
          data={categoryOptions}
          value={filters.categoryId === null ? null : String(filters.categoryId)}
          onChange={(v) => onChange({ ...filters, categoryId: v === null ? null : Number(v) })}
          clearable
          searchable
        />
        <TagsInput
          classNames={{ ...field.classNames, pillsList: tagClasses.scrollPills }}
          label={t("transactions.tags")}
          data={tags}
          value={filters.tags}
          onChange={(v) => onChange({ ...filters, tags: v })}
          clearable
        />
        <Choices label={t("filters.transfers")}>
          {transferOptions.map((o) => (
            <Choice
              key={o.value}
              pressed={filters.transfers === o.value}
              onClick={() => onChange({ ...filters, transfers: o.value })}
            >
              {o.label}
            </Choice>
          ))}
        </Choices>
        <div className={classes.two}>
          <TextInput
            {...field}
            label={t("filters.amountMin")}
            inputMode="decimal"
            value={amin}
            onChange={(e) => setAmin(e.currentTarget.value)}
            onBlur={() => onChange({ ...filters, amountMin: amountToMinor(amin) })}
          />
          <TextInput
            {...field}
            label={t("filters.amountMax")}
            inputMode="decimal"
            value={amax}
            onChange={(e) => setAmax(e.currentTarget.value)}
            onBlur={() => onChange({ ...filters, amountMax: amountToMinor(amax) })}
          />
        </div>
        <TextInput
          {...field}
          label={t("filters.search")}
          type="search"
          enterKeyHint="search"
          data-autofocus={findFirst || undefined}
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
          onBlur={() => onChange({ ...filters, text })}
          onKeyDown={(e) => {
            if (e.key === "Enter") onChange({ ...filters, text });
          }}
        />
        {(["hideFuture", "noFlags", "uncategorised"] as const).map((k) => (
          <Switch
            key={k}
            size="md"
            labelPosition="left"
            classNames={{ root: classes.switchRow, body: classes.switchBody }}
            label={t(`filters.${k}`)}
            checked={filters[k]}
            onChange={(e) => onChange({ ...filters, [k]: e.currentTarget.checked })}
          />
        ))}
      </div>
    );
  }

  return (
    <Card withBorder padding="xs">
      <Stack gap="xs">
        <Group gap="xs" align="flex-end" wrap="wrap">
          {dates && (
            <Select
              label={t("filters.dateRange")}
              data={PRESETS.map((p) => ({ value: p, label: t(`filters.presets.${p}`) }))}
              value={filters.preset}
              onChange={(v) => onChange({ ...filters, preset: (v as DatePreset) ?? "all" })}
              allowDeselect={false}
              w={w(150)}
            />
          )}
          {dates && filters.preset === "custom" && (
            <>
              <TextInput
                type="date"
                label={t("filters.from")}
                value={filters.from}
                onChange={(e) => onChange({ ...filters, from: e.currentTarget.value })}
                w={w(150)}
              />
              <TextInput
                type="date"
                label={t("filters.to")}
                value={filters.to}
                onChange={(e) => onChange({ ...filters, to: e.currentTarget.value })}
                w={w(150)}
              />
            </>
          )}
          <Select
            label={t("transactions.status")}
            data={STATUSES.map((s) => ({ value: String(s), label: t(`status.${s}`) }))}
            value={filters.status === null ? null : String(filters.status)}
            onChange={(v) => onChange({ ...filters, status: v === null ? null : Number(v) })}
            clearable
            w={w(130)}
          />
          <Select
            label={t("transactions.payee")}
            data={payees.map((p) => ({ value: String(p.id), label: p.name }))}
            value={filters.payeeId === null ? null : String(filters.payeeId)}
            onChange={(v) => onChange({ ...filters, payeeId: v === null ? null : Number(v) })}
            clearable
            searchable
            w={w(160)}
          />
          <Select
            label={t("transactions.category")}
            data={categoryOptions}
            value={filters.categoryId === null ? null : String(filters.categoryId)}
            onChange={(v) => onChange({ ...filters, categoryId: v === null ? null : Number(v) })}
            clearable
            searchable
            w={w(170)}
          />
          <TagsInput
            label={t("transactions.tags")}
            data={tags}
            value={filters.tags}
            onChange={(v) => onChange({ ...filters, tags: v })}
            clearable
            // Same fixed-width, single-line scrolling-pills field as Quick Add so
            // the two behave identically (see tagPills.module.css).
            style={{ flex: stacked ? "1 1 100%" : "0 0 170px", minWidth: 0 }}
            styles={{ input: { minWidth: 0 } }}
            classNames={{ pillsList: tagClasses.scrollPills }}
          />
          <Select
            label={t("filters.transfers")}
            data={transferOptions}
            value={filters.transfers}
            onChange={(v) => onChange({ ...filters, transfers: (v as TransferFilter) ?? "all" })}
            allowDeselect={false}
            w={w(170)}
          />
          <TextInput
            label={t("filters.amountMin")}
            value={amin}
            onChange={(e) => setAmin(e.currentTarget.value)}
            onBlur={() => onChange({ ...filters, amountMin: amountToMinor(amin) })}
            w={w(110)}
          />
          <TextInput
            label={t("filters.amountMax")}
            value={amax}
            onChange={(e) => setAmax(e.currentTarget.value)}
            onBlur={() => onChange({ ...filters, amountMax: amountToMinor(amax) })}
            w={w(110)}
          />
          <TextInput
            label={t("filters.search")}
            value={text}
            onChange={(e) => setText(e.currentTarget.value)}
            onBlur={() => onChange({ ...filters, text })}
            onKeyDown={(e) => {
              if (e.key === "Enter") onChange({ ...filters, text });
            }}
            w={w(180)}
          />
        </Group>
        {/* The three toggles grouped together on their own row. Clear lives on
            the section header (see TransactionsPage) so it stays reachable even
            when the filters section is collapsed. */}
        <Group gap="lg" wrap="wrap">
          <Switch
            label={t("filters.hideFuture")}
            checked={filters.hideFuture}
            onChange={(e) => onChange({ ...filters, hideFuture: e.currentTarget.checked })}
          />
          <Switch
            label={t("filters.noFlags")}
            checked={filters.noFlags}
            onChange={(e) => onChange({ ...filters, noFlags: e.currentTarget.checked })}
          />
          <Switch
            label={t("filters.uncategorised")}
            checked={filters.uncategorised}
            onChange={(e) => onChange({ ...filters, uncategorised: e.currentTarget.checked })}
          />
        </Group>
      </Stack>
    </Card>
  );
}

/** A field whose values are tapped rather than picked from a list. */
function Choices({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className={classes.field}>
      <Text id={id} className={classes.fieldLabel}>
        {label}
      </Text>
      <div role="group" aria-labelledby={id} className={classes.choices}>
        {children}
      </div>
    </div>
  );
}

function Choice({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <UnstyledButton className={classes.choice} aria-pressed={pressed} onClick={onClick}>
      {children}
    </UnstyledButton>
  );
}
