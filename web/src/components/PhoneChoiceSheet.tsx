import { Drawer, UnstyledButton } from "@mantine/core";
import { IconCheck } from "@tabler/icons-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";

import classes from "./PhoneBar.module.css";
import { phoneSheetClassNames, SHEET_Z } from "./phoneSheet";

/**
 * A page's one filter on a phone (#923): the bar's Filters slot opens it from
 * the bottom, as Menu and More open, one row per choice with the one in force
 * ticked. Picking a row applies it and closes the sheet. A second choice
 * (`then`) lists under its own heading, as Reports' kind then grouping (#924).
 */
export function PhoneChoiceSheet({
  opened,
  onClose,
  title,
  options,
  value,
  onChange,
  then,
}: {
  opened: boolean;
  onClose: () => void;
  title: string;
  options: { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
  then?: {
    title: string;
    options: { value: string; label: string }[];
    value: string;
    onChange: (value: string) => void;
  };
}) {
  const { t } = useTranslation();
  const thenId = useId();
  const rows = (
    list: { value: string; label: string }[],
    current: string,
    pick: (value: string) => void,
  ) =>
    list.map((o) => (
      <UnstyledButton
        key={o.value}
        className={classes.row}
        aria-pressed={o.value === current}
        onClick={() => {
          pick(o.value);
          onClose();
        }}
      >
        {/* The tick's place is kept on every row, so the names line up. */}
        <IconCheck
          size={22}
          stroke={1.75}
          aria-hidden
          style={{ visibility: o.value === current ? undefined : "hidden" }}
        />
        <span className={classes.rowText}>
          <b>{o.label}</b>
        </span>
      </UnstyledButton>
    ));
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
      {rows(options, value, onChange)}
      {then && (
        <div role="group" aria-labelledby={thenId}>
          <div className={classes.rule} />
          <p id={thenId} className={classes.group}>
            {then.title}
          </p>
          {rows(then.options, then.value, then.onChange)}
        </div>
      )}
    </Drawer>
  );
}
