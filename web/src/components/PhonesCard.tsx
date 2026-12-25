import { ActionIcon, Button, Divider, Group, Modal, Stack, Text, TextInput } from "@mantine/core";
import { IconDeviceMobile, IconPencil, IconUnlink } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { renamePhone, unlinkPhone, type Phone } from "../api/client";
import { localDay, useDateFormat } from "../dates";
import { notifyError } from "../notifyError";
import { usePhones } from "../pages/settings/rowContext";
import { SettingRow, SettingState } from "../pages/settings/SettingRow";
import { useConfirm } from "./confirmContext";
import { ErrorMessage } from "./ErrorMessage";

// PhonesCard is the user's linked phones (#980): the row in Settings › Account,
// and the modal that lists, renames and unlinks them. The app does the linking.
export function PhonesCard() {
  const { t } = useTranslation();
  const list = usePhones();
  const count = list.data?.length ?? 0;
  const [open, setOpen] = useState(false);
  if (list.isError && !list.data) {
    return (
      <SettingRow
        id="phones"
        testId="phones"
        description={
          <span role="alert" style={{ color: "var(--cb-negative)" }}>
            <ErrorMessage error={list.error} />
          </span>
        }
      />
    );
  }
  // Still here behind the modal that unlinked the last one.
  if (count === 0 && !open) return null;

  return (
    <>
      <SettingRow
        id="phones"
        testId="phones"
        control={
          <>
            <SettingState tone={count > 0 ? "ok" : "off"}>
              {t("phones.count", { count })}
            </SettingState>
            <Button variant="default" onClick={() => setOpen(true)}>
              {t("phones.manage")}
            </Button>
          </>
        }
      />
      <PhonesModal opened={open} onClose={() => setOpen(false)} phones={list.data ?? []} />
    </>
  );
}

function PhonesModal({
  opened,
  onClose,
  phones,
}: {
  opened: boolean;
  onClose: () => void;
  phones: Phone[];
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const date = useDateFormat();
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);
  const [asking, setAsking] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["phones"] });

  // The name's field takes the focus with it when it goes: back to its pencil.
  const pencil = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!editing && document.activeElement === document.body) pencil.current?.focus();
  }, [editing]);

  // An unlinked phone's row goes with the focus in it: back to the dialog.
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (document.activeElement !== document.body) return;
    body.current?.closest("[role=dialog]")?.querySelector("button")?.focus();
  }, [phones.length]);

  const rename = useMutation({
    mutationFn: ({ id, name }: { id: number; name: string }) => renamePhone(id, name),
    onSuccess: (_, { id }) => {
      // Another phone's name may be open by now.
      setEditing((now) => (now?.id === id ? null : now));
      void refresh();
    },
    onError: notifyError,
  });
  const unlink = useMutation({
    mutationFn: unlinkPhone,
    onSuccess: () => void refresh(),
    onError: notifyError,
  });

  // An empty or unchanged name just closes the field.
  const saveName = (p: Phone) => {
    if (!editing || (rename.isPending && rename.variables.id === p.id)) return;
    const name = editing.name.trim();
    if (!name || name === p.name) setEditing(null);
    else rename.mutate({ id: p.id, name });
  };

  const askUnlink = async (p: Phone) => {
    setAsking(true);
    const ok = await confirm({
      title: t("phones.unlinkTitle", { name: p.name }),
      body: `${t("phones.unlinkBody")}\n\n${t("phones.unlinkOffline")}`,
      confirmLabel: t("phones.unlink"),
      danger: true,
    });
    // Not before the Escape that answered it has passed: the list hears it too.
    setTimeout(() => setAsking(false));
    if (ok) unlink.mutate(p.id);
  };

  const meta = (p: Phone) => {
    const linked = date(localDay(p.createdAt));
    const today = localDay(new Date().toISOString());
    const days = Math.round((Date.parse(today) - Date.parse(localDay(p.lastSeenAt))) / 86_400_000);
    if (days > 0) return t("phones.metaDays", { linked, count: days });
    const time = new Date(p.lastSeenAt).toLocaleTimeString(i18n.language, {
      hour: "2-digit",
      minute: "2-digit",
    });
    return t("phones.metaToday", { linked, time });
  };

  const close = () => {
    pencil.current = null;
    setEditing(null);
    onClose();
  };

  return (
    <Modal
      opened={opened}
      onClose={close}
      title={t("phones.title")}
      size={540}
      closeOnEscape={!asking}
      styles={{ title: { fontSize: 17, fontWeight: 600 } }}
    >
      <Stack gap={12} ref={body}>
        {phones.map((p, i) => (
          <Fragment key={p.id}>
            {i > 0 && <Divider />}
            <Group wrap="nowrap" gap={14} mih={60}>
              <IconDeviceMobile size={22} stroke={1.6} style={{ flexShrink: 0 }} aria-hidden />
              {editing?.id === p.id ? (
                <TextInput
                  flex={1}
                  aria-label={t("phones.name")}
                  value={editing.name}
                  maxLength={60}
                  autoFocus
                  // Escape closes the field, not the list.
                  data-mantine-stop-propagation="true"
                  onChange={(e) => setEditing({ id: p.id, name: e.currentTarget.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) saveName(p);
                    if (e.key === "Escape") setEditing(null);
                  }}
                  onBlur={() => saveName(p)}
                />
              ) : (
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Text fz={15} fw={600} lineClamp={2} style={{ overflowWrap: "anywhere" }}>
                    {p.name}
                  </Text>
                  <Text fz={13.5} c="dimmed">
                    {meta(p)}
                  </Text>
                </div>
              )}
              <Group gap={0} wrap="nowrap">
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size={44}
                  aria-label={t("phones.renameOne", { name: p.name })}
                  onClick={(e) => {
                    pencil.current = e.currentTarget;
                    setEditing({ id: p.id, name: p.name });
                  }}
                >
                  <IconPencil size={18} />
                </ActionIcon>
                <ActionIcon
                  variant="subtle"
                  color="red"
                  size={44}
                  aria-label={t("phones.unlinkOne", { name: p.name })}
                  onClick={() => void askUnlink(p)}
                >
                  <IconUnlink size={18} color="var(--cb-negative)" />
                </ActionIcon>
              </Group>
            </Group>
          </Fragment>
        ))}
        <Text fz={13.5} lh={1.5} c="dimmed">
          {t(phones.length > 0 ? "phones.how" : "phones.howFirst")}
        </Text>
      </Stack>
    </Modal>
  );
}
