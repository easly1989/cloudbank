import {
  ActionIcon,
  Anchor,
  Box,
  Button,
  Divider,
  Drawer,
  Group,
  Indicator,
  Popover,
  ScrollArea,
  Stack,
  Text,
  Tooltip,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import {
  IconAlertTriangle,
  IconBell,
  IconCalendarDue,
  IconCalendarStats,
  IconListCheck,
  IconPigMoney,
  IconReceipt2,
  IconRefresh,
  IconReportMoney,
  IconSettings,
  IconShieldLock,
  IconSparkles,
  IconTrendingDown,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";

import { seenReminders } from "../api/appReminders";
import {
  getBills,
  getNotificationSettings,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  NOTIFICATION_SETTINGS_KEY,
  setNotificationSettings,
  type AppNotification,
  type Bill,
  type NotificationKind,
} from "../api/client";
import { useInApp } from "../bootQueries";
import { watchTaps } from "../saveFile";
import { useWallet } from "../wallet/WalletProvider";
import { bellSection, bellWhen, type BellSection } from "./notificationTime";

// The bell (#685): everything CloudBank told the reader in the last 90 days,
// newest first. It sits first among the page header's buttons, beside the
// privacy eye; on a phone it moves to the top bar and opens a sheet from the
// bottom, where a thumb reaches it.

const NOTIFICATIONS_KEY = ["notifications"] as const;

const problem = <IconAlertTriangle size={16} color="var(--cb-attention)" />;
const security = <IconShieldLock size={16} color="var(--mantine-color-dimmed)" />;

const KIND_ICON: Record<NotificationKind, React.ReactNode> = {
  new_device: security,
  two_factor_off: security,
  new_api_token: security,
  bank_sync_failed: problem,
  consent_expiring: problem,
  mail_stopped: problem,
  mail_unrecognized: problem,
  review_waiting: <IconListCheck size={16} color="var(--mantine-color-dimmed)" />,
  bills: <IconCalendarDue size={16} color="var(--mantine-color-dimmed)" />,
  large_transaction: <IconReceipt2 size={16} color="var(--mantine-color-dimmed)" />,
  low_balance: <IconTrendingDown size={16} color="var(--mantine-color-dimmed)" />,
  budget: <IconReportMoney size={16} color="var(--mantine-color-dimmed)" />,
  goal: <IconPigMoney size={16} color="var(--mantine-color-dimmed)" />,
  summary_weekly: <IconCalendarStats size={16} color="var(--mantine-color-dimmed)" />,
  summary_monthly: <IconCalendarStats size={16} color="var(--mantine-color-dimmed)" />,
  new_version: <IconRefresh size={16} color="var(--mantine-color-dimmed)" />,
  ai_report: <IconSparkles size={16} color="var(--cb-ai-a)" />,
  ai_proposal: <IconSparkles size={16} color="var(--cb-ai-a)" />,
  unusual_transaction: <IconSparkles size={16} color="var(--cb-ai-a)" />,
};

const SECTIONS: BellSection[] = ["today", "week", "earlier"];

/**
 * The open wallet's overdue bills, worked out now as Schedules does (#807).
 * The stored "bills" reminders are written by a daily job, so a bill that went
 * overdue since would otherwise leave the bell saying there is nothing new.
 */
function useOverdueBills(): Bill[] {
  const { currentWallet } = useWallet();
  const walletId = currentWallet?.id ?? 0;
  const { data } = useQuery({
    queryKey: ["bills", walletId],
    queryFn: () => getBills(walletId),
    enabled: walletId > 0,
    // Part of the shell: its failure must not take the page down (queryClient.ts).
    throwOnError: false,
  });
  return (data?.bills ?? []).filter((b) => b.state === "overdue");
}

/** Opens what a notification is about, and marks it read. */
function useOpenNote() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { currentWallet, setCurrentWalletId } = useWallet();
  const markOne = useMutation({
    mutationFn: markNotificationRead,
    onSettled: () => qc.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  });
  return (n: AppNotification) => {
    if (!n.read) markOne.mutate(n.id);
    // It is about another wallet: open it there, not in the one on screen.
    if (n.walletId && n.walletId !== currentWallet?.id) setCurrentWalletId(n.walletId);
    if (n.url.startsWith("/")) navigate(n.url);
  };
}

function Panel({ phone, onDone }: { phone: boolean; onDone: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const openNote = useOpenNote();
  const inApp = useInApp();
  const { data } = useQuery({
    queryKey: NOTIFICATIONS_KEY,
    queryFn: listNotifications,
    // Part of the shell: its failure must not take the page down (queryClient.ts).
    throwOnError: false,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
  const markAll = useMutation({ mutationFn: markAllNotificationsRead, onSettled: refresh });
  const items = data?.items ?? [];
  // What the person has seen here is no news for the Android app's morning reminder.
  const newest = items[0]?.id;
  useEffect(() => {
    if (inApp && newest) seenReminders(newest).catch(() => {}); // then it comes once more
  }, [inApp, newest]);
  const overdue = useOverdueBills();
  const now = new Date();
  const day = new Intl.DateTimeFormat(i18n.language, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

  const open = (n: AppNotification) => {
    onDone();
    openNote(n);
  };

  return (
    <Stack gap={0} tabIndex={-1} data-autofocus style={{ outline: "none" }}>
      <Group justify="space-between" px={14} py={10}>
        <Text fw={700} fz={16}>
          {t("notif.title")}
        </Text>
        {(data?.unread ?? 0) > 0 && (
          <Button
            size="compact-xs"
            variant="subtle"
            loading={markAll.isPending}
            onClick={() => markAll.mutate()}
          >
            {t("notif.markAll")}
          </Button>
        )}
      </Group>
      <Divider />
      {items.length === 0 && overdue.length === 0 ? (
        <Text c="dimmed" fz={14} px={14} py={24} ta="center">
          {t("notif.empty")}
        </Text>
      ) : (
        <ScrollArea.Autosize mah={phone ? "calc(85vh - 120px)" : 460} type="scroll">
          <Stack gap={2} p={6}>
            {overdue.length > 0 && (
              <button
                type="button"
                className="cb-note"
                data-testid="bell-overdue"
                onClick={() => {
                  onDone();
                  navigate("/schedules");
                }}
              >
                <span className="cb-note-kind">
                  <IconCalendarDue size={16} color="var(--cb-attention)" />
                </span>
                <Box style={{ minWidth: 0 }}>
                  <Text fz={14} fw={650} lh={1.3}>
                    {t("notif.overdue", { count: overdue.length })}
                  </Text>
                  <Text fz={13} c="dimmed" lh={1.4} lineClamp={2}>
                    {overdue.length === 1
                      ? t("notif.overdueBill", {
                          name: overdue[0].name,
                          date: day.format(new Date(`${overdue[0].dueDate}T00:00:00Z`)),
                        })
                      : overdue.map((b) => b.name).join(", ")}
                  </Text>
                </Box>
                <span />
              </button>
            )}
            {SECTIONS.map((section) => {
              const notes = items.filter((n) => bellSection(n.createdAt, now) === section);
              if (notes.length === 0) return null;
              return (
                <Box key={section}>
                  <Text fz={12} c="dimmed" px={12} pt={8} pb={2}>
                    {t(`notif.${section}`)}
                  </Text>
                  {notes.map((n) => (
                    <button key={n.id} type="button" className="cb-note" onClick={() => open(n)}>
                      <span className="cb-note-kind">{KIND_ICON[n.kind]}</span>
                      <Box style={{ minWidth: 0 }}>
                        <Group justify="space-between" gap={8} wrap="nowrap" align="baseline">
                          <Text fz={14} fw={n.read ? 500 : 650} lh={1.3}>
                            {n.title}
                          </Text>
                          <Text fz={12} c="dimmed" style={{ whiteSpace: "nowrap" }}>
                            {bellWhen(n.createdAt, now, i18n.language, t("notif.yesterday"))}
                          </Text>
                        </Group>
                        <Text fz={13} c="dimmed" lh={1.4} lineClamp={2}>
                          {n.body}
                        </Text>
                      </Box>
                      {n.read ? (
                        <span />
                      ) : (
                        <span className="cb-note-dot" role="img" aria-label={t("notif.unread")} />
                      )}
                    </button>
                  ))}
                </Box>
              );
            })}
          </Stack>
        </ScrollArea.Autosize>
      )}
      <Divider />
      <Group px={14} py={10}>
        <Anchor component={Link} to="/settings/notifications" fz="sm" onClick={onDone}>
          <Group gap={6}>
            <IconSettings size={15} />
            {t("notif.settingsLink")}
          </Group>
        </Anchor>
      </Group>
    </Stack>
  );
}

// The reader's time zone, from this browser, for the digest and the quiet
// hours (#692): sent once per load, when it changed. The bell is on every
// page of a signed-in reader, so it carries this.
let zoneSent = false;

function useSendTimeZone() {
  const qc = useQueryClient();
  useEffect(() => {
    if (zoneSent) return;
    zoneSent = true;
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    // The settings the boot call brought, when it did (#836).
    void qc
      .ensureQueryData({ queryKey: NOTIFICATION_SETTINGS_KEY, queryFn: getNotificationSettings })
      .then((s) =>
        zone && s.timezone !== zone ? setNotificationSettings({ timezone: zone }) : null,
      )
      .then((s) => s && qc.setQueryData(NOTIFICATION_SETTINGS_KEY, s))
      .catch(() => {
        zoneSent = false;
      });
  }, [qc]);
}

/** The bell. `size` and `variant` match the buttons it sits beside. */
export function NotificationBell({
  size = 40,
  variant = "default",
}: {
  size?: number;
  variant?: "default" | "subtle";
}) {
  const { t } = useTranslation();
  const phone = useMediaQuery("(max-width: 47.99em)") ?? false;
  const [opened, setOpened] = useState(false);
  useSendTimeZone();
  // The person has tapped the Android app's reminder: what it is about, or all of them here.
  const qc = useQueryClient();
  const openNote = useOpenNote();
  const openTapped = useEffectEvent(async (entry: number) => {
    const list = await qc
      .fetchQuery({ queryKey: NOTIFICATIONS_KEY, queryFn: listNotifications, staleTime: 0 })
      .catch(() => null);
    const note = list?.items.find((n) => n.id === entry);
    if (note) openNote(note);
    else setOpened(true);
  });
  useEffect(() => watchTaps((entry) => void openTapped(entry)), []);
  // A light poll: the bell is on every page, and a reminder written by the
  // daily job should show without a reload.
  const { data } = useQuery({
    // Part of the shell: its failure must not take the page down (queryClient.ts).
    throwOnError: false,
    queryKey: NOTIFICATIONS_KEY,
    queryFn: listNotifications,
    refetchInterval: 60_000,
  });
  const unread = data?.unread ?? 0;
  const overdue = useOverdueBills().length;
  // An unread bills reminder already counts these bills: count them once. The
  // live ones stay in the count until paid, whatever is marked read.
  const reminded = (data?.items ?? []).some((n) => n.kind === "bills" && !n.read);
  const count = unread + (reminded ? 0 : overdue);
  const close = () => setOpened(false);

  const button = (
    <Indicator
      label={count > 99 ? "99+" : count}
      size={16}
      offset={5}
      color="blue"
      disabled={!count}
    >
      <ActionIcon
        variant={variant}
        color="gray"
        size={size}
        radius={phone ? "xl" : undefined}
        aria-label={[
          unread ? t("notif.bellLabel", { count: unread }) : t("notif.title"),
          overdue ? t("notif.overdue", { count: overdue }) : "",
        ]
          .filter(Boolean)
          .join(", ")}
        aria-haspopup="dialog"
        aria-expanded={opened}
        onClick={() => setOpened((o) => !o)}
      >
        <IconBell size={18} />
      </ActionIcon>
    </Indicator>
  );

  if (phone) {
    return (
      <>
        {button}
        {/* The name goes on the dialog itself: on the closed root it named a
            div with no role, which ARIA does not allow. */}
        <Drawer.Root
          opened={opened}
          onClose={close}
          position="bottom"
          size="85%"
          padding={0}
          radius="md"
        >
          <Drawer.Overlay />
          <Drawer.Content aria-label={t("notif.title")}>
            <Drawer.Body>
              <Panel phone onDone={close} />
            </Drawer.Body>
          </Drawer.Content>
        </Drawer.Root>
      </>
    );
  }
  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      position="bottom-end"
      width={390}
      shadow="md"
      withinPortal
      trapFocus
    >
      <Popover.Target>
        <Tooltip label={t("notif.title")} withinPortal disabled={opened}>
          {button}
        </Tooltip>
      </Popover.Target>
      <Popover.Dropdown p={0} aria-label={t("notif.title")}>
        <Panel phone={false} onDone={close} />
      </Popover.Dropdown>
    </Popover>
  );
}
