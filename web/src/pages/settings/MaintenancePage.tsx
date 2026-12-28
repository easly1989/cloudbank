import { ActionIcon, Alert, Button, Group, Select, Stack, Text } from "@mantine/core";
import { IconAlertTriangle, IconDownload, IconTrash } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Navigate, useNavigate } from "react-router-dom";

import {
  checkAllWallets,
  deleteKeptBackup,
  downloadKeptBackup,
  getKeptBackups,
  setKeptSchedule,
  type BackupFrequency,
} from "../../api/client";
import { useAuth } from "../../auth/AuthProvider";
import { useInApp } from "../../bootQueries";
import { useConfirm } from "../../components/confirmContext";
import { ErrorMessage } from "../../components/ErrorMessage";
import { errorColor } from "../../amountTone";
import { notifyError } from "../../notifyError";
import { useWallet } from "../../wallet/WalletProvider";
import { BackupRows, HotBackupRow } from "../BackupCard";
import { IntegrityRow } from "../IntegrityCard";
import { AutoField } from "./AutoField";
import { RelatedSettings, SettingRow, SettingsGroup, SettingState } from "./SettingRow";

const FREQUENCIES: BackupFrequency[] = ["off", "daily", "weekly"];
const MAX_KEEP = 90;

/**
 * Settings › Backup & maintenance (#959): the whole app's backups and checks
 * for an administrator, then the open wallet's. The rows that were already in
 * Wallet and Administration are the same ones; what is new is the backups
 * CloudBank keeps by itself on the server.
 */
export function MaintenanceSection() {
  const { t } = useTranslation();
  const isAdmin = !!useAuth().user?.isAdmin;
  const { currentWallet: w } = useWallet();
  // In the Android app the automatic backup is not the server's to keep.
  const app = useInApp();
  if (!w && !isAdmin) return <Navigate to="/settings/home" replace />;
  return (
    <>
      {isAdmin && (
        <SettingsGroup title={t("maintenance.appGroup")}>
          <HotBackupRow />
          <KeptRows walletId={null} />
          <AllIntegrityRow />
        </SettingsGroup>
      )}
      {w && (
        // Keyed by the wallet: a check's findings and a schedule are that wallet's
        // only. Not the backup rows: a restore switches the wallet halfway.
        <SettingsGroup title={t("maintenance.walletGroup")}>
          <IntegrityRow key={`integrity-${w.id}`} />
          <BackupRows />
          {w.role === "owner" && !app && <KeptRows key={`kept-${w.id}`} walletId={w.id} />}
        </SettingsGroup>
      )}
      <RelatedSettings ids={["export", "import"]} />
    </>
  );
}

/** The schedule and the copies kept, of the whole database (null) or a wallet. */
function KeptRows({ walletId }: { walletId: number | null }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const prefix = walletId === null ? "db" : "wallet";
  const key = ["keptBackups", walletId ?? "db"];
  const kept = useQuery({
    queryKey: key,
    queryFn: () => getKeptBackups(walletId),
    throwOnError: false, // the row shows it
  });
  const save = useMutation({
    mutationFn: (s: { frequency: BackupFrequency; keep: number }) =>
      setKeptSchedule(walletId, s.frequency, s.keep),
    onSuccess: (res) => qc.setQueryData(key, res),
  });
  const download = useMutation({
    mutationFn: (name: string) => downloadKeptBackup(walletId, name),
    onError: notifyError,
  });
  const remove = useMutation({
    mutationFn: (name: string) => deleteKeptBackup(walletId, name),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
    onError: notifyError,
  });

  const when = (iso: string) =>
    new Date(iso).toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" });
  const size = (n: number) =>
    new Intl.NumberFormat(i18n.language, {
      style: "unit",
      unit: n < 1 << 20 ? "kilobyte" : "megabyte",
      maximumFractionDigits: 1,
    }).format(n < 1 << 20 ? n / 1024 : n / (1 << 20));

  const s = kept.data?.schedule;
  const files = kept.data?.files ?? [];
  // Off for this scope, or for the whole server.
  const off = !s?.enabled || s.frequency === "off";
  const frequency = save.isPending ? save.variables.frequency : s?.frequency;

  const askDelete = async (name: string) => {
    const ok = await confirm({
      title: t("maintenance.deleteTitle"),
      body: t("maintenance.deleteBody", { name }),
      confirmLabel: t("maintenance.deleteConfirm"),
      cancelLabel: t("maintenance.deleteCancel"),
      danger: true,
    });
    if (ok) remove.mutate(name);
  };

  return (
    <>
      <SettingRow
        id={`${prefix}-schedule`}
        control={
          s && (
            <SettingState tone={off ? "off" : s.lastError ? "warn" : "ok"}>
              {off
                ? t("maintenance.freq.off")
                : s.lastError === "interrupted"
                  ? t("maintenance.lastUnfinished")
                  : s.lastError
                    ? t("maintenance.lastFailed")
                    : t(`maintenance.freq.${s.frequency}`)}
            </SettingState>
          )
        }
      >
        {s && (
          <Stack gap="sm">
            <Select
              label={t("maintenance.frequency")}
              maw={360}
              data={FREQUENCIES.map((f) => ({ value: f, label: t(`maintenance.freq.${f}`) }))}
              value={frequency}
              onChange={(v) =>
                v &&
                save.mutate(
                  { frequency: v as BackupFrequency, keep: s.keep },
                  { onError: notifyError },
                )
              }
              // One save at a time: each sends the other's value along.
              disabled={!s.enabled || save.isPending}
              allowDeselect={false}
            />
            <AutoField
              showLabel
              kind="number"
              label={t("maintenance.keep")}
              value={String(s.keep)}
              min={1}
              max={MAX_KEEP}
              width={160}
              disabled={save.isPending}
              onSave={(v) => save.mutateAsync({ frequency: s.frequency, keep: Number(v) })}
            />
            <Text size="xs" c="dimmed">
              {t("maintenance.keepHint", { max: MAX_KEEP })}
            </Text>
            {!s.enabled && <Text size="sm">{t("maintenance.serverOff")}</Text>}
            {s.lastError ? (
              <Text size="sm" c={errorColor}>
                {t("maintenance.lastError", { when: when(s.lastRunAt) })}{" "}
                {t(`maintenance.error.${s.lastError}`)}
              </Text>
            ) : s.lastRunAt ? (
              <Text size="sm">{t("maintenance.lastRun", { when: when(s.lastRunAt) })}</Text>
            ) : (
              !off && <Text size="sm">{t("maintenance.firstSoon")}</Text>
            )}
            <Text size="xs" c="dimmed">
              {t("maintenance.sameDisk")}
            </Text>
          </Stack>
        )}
      </SettingRow>
      <SettingRow
        id={`${prefix}-kept`}
        // What went wrong is not left behind a closed row.
        open={kept.isLoadingError || undefined}
        control={
          kept.data && (
            <SettingState tone={files.length > 0 ? "ok" : "off"}>
              {t("maintenance.keptCount", { count: files.length })}
            </SettingState>
          )
        }
      >
        {kept.isLoadingError && (
          <Alert color="red" icon={<IconAlertTriangle size={16} />}>
            <ErrorMessage error={kept.error} />
          </Alert>
        )}
        {kept.data && files.length === 0 && (
          <Text size="sm" c="dimmed">
            {t("maintenance.none")}
          </Text>
        )}
        {files.length > 0 && (
          <Stack gap={4}>
            {files.map((f) => (
              <Group key={f.name} justify="space-between" wrap="nowrap">
                <Text size="sm">
                  {when(f.createdAt)} · {size(f.size)}
                </Text>
                <Group gap={4} wrap="nowrap">
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    aria-label={t("maintenance.downloadFile", { name: f.name })}
                    onClick={() => download.mutate(f.name)}
                    loading={download.isPending && download.variables === f.name}
                  >
                    <IconDownload size={16} />
                  </ActionIcon>
                  <ActionIcon
                    variant="subtle"
                    color="red"
                    aria-label={t("maintenance.deleteFile", { name: f.name })}
                    onClick={() => void askDelete(f.name)}
                    loading={remove.isPending && remove.variables === f.name}
                  >
                    <IconTrash size={16} />
                  </ActionIcon>
                </Group>
              </Group>
            ))}
          </Stack>
        )}
      </SettingRow>
    </>
  );
}

/** The integrity check of every wallet, each with a way to its own check. */
function AllIntegrityRow() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { wallets, setCurrentWalletId } = useWallet();
  const run = useMutation({ mutationFn: checkAllWallets, onError: notifyError });
  const found = run.data?.wallets;
  return (
    <SettingRow
      id="all-integrity"
      open={!!found}
      control={
        <Button variant="default" onClick={() => run.mutate()} loading={run.isPending}>
          {t("integrity.run")}
        </Button>
      }
    >
      {found && (
        <Stack gap={4}>
          {found.map((w) => {
            const count = w.issues.reduce((n, i) => n + i.count, 0);
            // A wallet the administrator is not a member of stays closed to them.
            const member = wallets.some((m) => m.id === w.id);
            return (
              <Group key={w.id} justify="space-between" wrap="nowrap">
                <Text size="sm" truncate>
                  {w.title}
                </Text>
                <Group gap="xs" wrap="nowrap">
                  <SettingState tone={count > 0 ? "warn" : "ok"}>
                    {count > 0 ? t("maintenance.issues", { count }) : t("maintenance.allClean")}
                  </SettingState>
                  {member && (
                    <Button
                      size="xs"
                      variant="subtle"
                      aria-label={t("maintenance.openCheck", { title: w.title })}
                      onClick={() => {
                        setCurrentWalletId(w.id);
                        navigate("/settings/maintenance#integrity");
                      }}
                    >
                      {t("maintenance.open")}
                    </Button>
                  )}
                </Group>
              </Group>
            );
          })}
        </Stack>
      )}
    </SettingRow>
  );
}
