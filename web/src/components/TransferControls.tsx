import { ActionIcon, SegmentedControl, Select, Stack, Text } from "@mantine/core";
import { IconArrowsUpDown } from "@tabler/icons-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";

import { errorColor } from "../amountTone";
import { ENTRY_SHEET } from "./entrySheetTheme";

export type EntryKind = "expense" | "income" | "transfer";

/**
 * What an entry is, under the title of the add panel and of the schedule
 * sheet: money out, money in, or a transfer between two accounts. `disabled`
 * lists the kinds an existing entry cannot be turned into.
 */
export function EntryKindSwitch({
  value,
  onChange,
  disabled = [],
}: {
  value: EntryKind;
  onChange: (kind: EntryKind) => void;
  disabled?: EntryKind[];
}) {
  const { t } = useTranslation();
  const label: Record<EntryKind, string> = {
    expense: t("transactions.type.expense"),
    income: t("transactions.type.income"),
    transfer: t("transfers.transfer"),
  };
  return (
    <SegmentedControl
      fullWidth
      aria-label={t("transactions.type.label")}
      value={value}
      onChange={(v) => onChange(v as EntryKind)}
      data={(["expense", "income", "transfer"] as const).map((k) => ({
        value: k,
        label: label[k],
        disabled: disabled.includes(k),
      }))}
    />
  );
}

/**
 * The two accounts of a transfer, From above To, with a round button between
 * them that swaps them. `error` says why the pair cannot be saved.
 */
export function TransferAccounts({
  options,
  fromId,
  toId,
  onFrom,
  onTo,
  onSwap,
  locked = false,
  error,
}: {
  options: { value: string; label: string }[];
  fromId: string | null;
  toId: string | null;
  onFrom: (id: string) => void;
  onTo: (id: string) => void;
  onSwap: () => void;
  /** An existing transfer keeps its two accounts. */
  locked?: boolean;
  error?: string;
}) {
  const { t } = useTranslation();
  const errorId = useId();
  return (
    <>
      <div style={{ position: "relative" }}>
        <Stack gap={ENTRY_SHEET.pairGap}>
          <Select
            label={t("transfers.from")}
            data={options}
            value={fromId}
            onChange={(v) => v && onFrom(v)}
            disabled={locked}
            allowDeselect={false}
            searchable
          />
          <Select
            label={t("transfers.to")}
            data={options}
            value={toId}
            onChange={(v) => v && onTo(v)}
            disabled={locked}
            allowDeselect={false}
            searchable
            error={!!error}
            aria-describedby={error ? errorId : undefined}
            // The red border marks the field; the account name keeps body ink
            // for contrast, and the message below carries the reason.
            styles={error ? { input: { color: "var(--mantine-color-text)" } } : undefined}
          />
        </Stack>
        <ActionIcon
          variant="default"
          radius="xl"
          size={34}
          aria-label={t("transfers.swap")}
          disabled={locked || !fromId || !toId}
          onClick={onSwap}
          style={{ position: "absolute", right: 44, top: "50%", transform: "translateY(-50%)" }}
        >
          <IconArrowsUpDown size={16} />
        </ActionIcon>
      </div>
      {error && (
        <Text id={errorId} size="sm" c={errorColor} role="alert">
          {error}
        </Text>
      )}
    </>
  );
}
