import { Drawer, UnstyledButton } from "@mantine/core";
import { IconCheck } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";

import classes from "./PhoneBar.module.css";
import { phoneSheetClassNames, SHEET_Z } from "./phoneSheet";

/**
 * A page's one filter on a phone (#923): the bar's Filters slot opens it from
 * the bottom, as Menu and More open, one row per choice with the one in force
 * ticked. Picking a row applies it and closes the sheet.
 */
export function PhoneChoiceSheet({
  opened,
  onClose,
  title,
  options,
  value,
  onChange,
}: {
  opened: boolean;
  onClose: () => void;
  title: string;
  options: { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      position="bottom"
      size="auto"
      zIndex={SHEET_Z}
      title={title}
      closeButtonProps={{ "aria-label": t("common.close") }}
      classNames={{ ...phoneSheetClassNames, body: classes.sheetBody }}
    >
      {options.map((o) => (
        <UnstyledButton
          key={o.value}
          className={classes.row}
          aria-pressed={o.value === value}
          onClick={() => {
            onChange(o.value);
            onClose();
          }}
        >
          {/* The tick's place is kept on every row, so the names line up. */}
          <IconCheck
            size={22}
            stroke={1.75}
            aria-hidden
            style={{ visibility: o.value === value ? undefined : "hidden" }}
          />
          <span className={classes.rowText}>
            <b>{o.label}</b>
          </span>
        </UnstyledButton>
      ))}
    </Drawer>
  );
}
