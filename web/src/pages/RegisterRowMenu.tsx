import { Menu } from "@mantine/core";
import {
  IconArrowMerge,
  IconArrowsExchange,
  IconCircleCheck,
  IconCopy,
  IconDeviceFloppy,
  IconLock,
  IconPencil,
  IconTrash,
} from "@tabler/icons-react";
import { useTranslation } from "react-i18next";

import type { RegisterRow } from "../api/client";

const STATUS_RECONCILED = 2;

/** Where the menu opens, and the row it is about. */
export type RowMenuAt = { x: number; y: number; row: RegisterRow };

/**
 * A row's menu, anchored where it was asked for: a right click on the
 * desktop's ledger, a long press on the phone's (#921). With several rows
 * selected it leads with what acts on all of them.
 */
export function RegisterRowMenu({
  menu,
  onClose,
  selected,
  onEdit,
  onDuplicate,
  onOtherSide,
  onDelete,
  onToggleStatus,
  onSaveTemplate,
  onMove,
  onBulkMerge,
  onBulkMove,
  onBulkEdit,
  onBulkDelete,
}: {
  menu: RowMenuAt | null;
  onClose: () => void;
  selected: Set<number>;
  onEdit: (row: RegisterRow) => void;
  onDuplicate: (row: RegisterRow) => void;
  /** From one entry of a transfer to the one in the other account. Absent while
   *  reconciling, which it would end. */
  onOtherSide?: (row: RegisterRow) => void;
  onDelete: (row: RegisterRow) => void;
  onToggleStatus: (row: RegisterRow, status: number) => void;
  onSaveTemplate: (row: RegisterRow) => void;
  onMove: (row: RegisterRow) => void;
  onBulkMerge?: () => void;
  onBulkMove?: () => void;
  onBulkEdit?: () => void;
  onBulkDelete?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Menu
      opened={menu != null}
      onClose={onClose}
      position="bottom-start"
      withinPortal
      shadow="md"
      width={210}
    >
      <Menu.Target>
        <div
          aria-hidden
          style={{
            position: "fixed",
            left: menu?.x ?? 0,
            top: menu?.y ?? 0,
            width: 0,
            height: 0,
          }}
        />
      </Menu.Target>
      <Menu.Dropdown>
        {menu &&
          (() => {
            const r = menu.row;
            const run = (fn: () => void) => () => {
              onClose();
              fn();
            };
            return (
              <>
                {selected.size > 1 && (onBulkEdit || onBulkDelete || onBulkMerge || onBulkMove) && (
                  <>
                    <Menu.Label>{t("bulk.title", { count: selected.size })}</Menu.Label>
                    {onBulkEdit && (
                      <Menu.Item leftSection={<IconPencil size={15} />} onClick={run(onBulkEdit)}>
                        {t("bulk.edit")}
                      </Menu.Item>
                    )}
                    {onBulkMove && (
                      <Menu.Item
                        leftSection={<IconArrowsExchange size={15} />}
                        onClick={run(onBulkMove)}
                      >
                        {t("move.action")}
                      </Menu.Item>
                    )}
                    {/* Only on one of the two: the items under it act on the row
                      clicked, and Merge would act on others. */}
                    {onBulkMerge && selected.size === 2 && selected.has(r.id) && (
                      <Menu.Item
                        leftSection={<IconArrowMerge size={15} />}
                        onClick={run(onBulkMerge)}
                      >
                        {t("merge.action")}
                      </Menu.Item>
                    )}
                    {onBulkDelete && (
                      <Menu.Item
                        color="red"
                        leftSection={<IconTrash size={15} />}
                        onClick={run(onBulkDelete)}
                      >
                        {t("bulk.delete")}
                      </Menu.Item>
                    )}
                    <Menu.Divider />
                  </>
                )}
                {r.payeeName ? <Menu.Label>{r.payeeName}</Menu.Label> : null}
                <Menu.Item leftSection={<IconPencil size={15} />} onClick={run(() => onEdit(r))}>
                  {t("transactions.edit")}
                </Menu.Item>
                <Menu.Item leftSection={<IconCopy size={15} />} onClick={run(() => onDuplicate(r))}>
                  {t("transactions.duplicate")}
                </Menu.Item>
                {onOtherSide && r.transferId != null && (
                  <Menu.Item
                    leftSection={<IconArrowsExchange size={15} />}
                    onClick={run(() => onOtherSide(r))}
                  >
                    {t("transfers.otherSide")}
                  </Menu.Item>
                )}
                <Menu.Item
                  leftSection={<IconArrowsExchange size={15} />}
                  onClick={run(() => onMove(r))}
                >
                  {t("move.action")}
                </Menu.Item>
                <Menu.Item
                  leftSection={<IconCircleCheck size={15} />}
                  onClick={run(() => onToggleStatus(r, r.status === 1 ? 0 : 1))}
                >
                  {t("register.markCleared")}
                </Menu.Item>
                <Menu.Item
                  leftSection={<IconLock size={15} />}
                  onClick={run(() =>
                    onToggleStatus(r, r.status === STATUS_RECONCILED ? 0 : STATUS_RECONCILED),
                  )}
                >
                  {t("register.markReconciled")}
                </Menu.Item>
                <Menu.Item
                  leftSection={<IconDeviceFloppy size={15} />}
                  onClick={run(() => onSaveTemplate(r))}
                >
                  {t("templates.saveAs")}
                </Menu.Item>
                <Menu.Divider />
                <Menu.Item
                  color="red"
                  leftSection={<IconTrash size={15} />}
                  onClick={run(() => onDelete(r))}
                >
                  {t("transactions.delete")}
                </Menu.Item>
              </>
            );
          })()}
      </Menu.Dropdown>
    </Menu>
  );
}
