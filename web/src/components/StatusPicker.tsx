import { Group, Select, type MantineSize } from "@mantine/core";
import { useTranslation } from "react-i18next";

import { STATUSES } from "../transactionEnums";
import { STATUS_ICONS } from "./statusIcons";

/**
 * The status as a select of its five names, each with its icon (#819). It
 * replaced a row of bare icons, which named the choice only on hover. `label`
 * is the visible label; without one, `ariaLabel` (or "Status") names it.
 */
export function StatusPicker({
  value,
  onChange,
  label,
  ariaLabel,
  size,
}: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
  ariaLabel?: string;
  size?: MantineSize;
}) {
  const { t } = useTranslation();
  const Current = STATUS_ICONS[Number(value)] ?? STATUS_ICONS[0];
  return (
    <Select
      label={label}
      size={size}
      aria-label={label ? undefined : (ariaLabel ?? t("transactions.status"))}
      data={STATUSES.map((s) => ({ value: String(s), label: t(`status.${s}`) }))}
      value={value}
      onChange={(v) => v && onChange(v)}
      allowDeselect={false}
      leftSection={<Current size={16} aria-hidden />}
      renderOption={({ option }) => {
        const Icon = STATUS_ICONS[Number(option.value)] ?? STATUS_ICONS[0];
        return (
          <Group gap={10} wrap="nowrap">
            <Icon size={16} aria-hidden style={{ flexShrink: 0 }} />
            {option.label}
          </Group>
        );
      }}
    />
  );
}
