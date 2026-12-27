import {
  Alert,
  Anchor,
  Badge,
  Button,
  Checkbox,
  Group,
  List,
  Select,
  Stack,
  Text,
} from "@mantine/core";
import { IconAlertTriangle, IconCircleCheck } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { amountColor } from "../amountTone";
import {
  ApiError,
  bulkEditTransactions,
  checkIntegrity,
  fixIntegrity,
  listCategories,
  resolveIntegrity,
  type IntegrityAction,
  type IntegrityIssue,
  type IntegrityRow as Row,
  type ReconciledCount,
} from "../api/client";
import { askReconciled } from "../askReconciled";
import { categoryOptionsOf } from "../components/categoryOptions";
import { useConfirm } from "../components/confirmContext";
import { dashboardBalancesQuery } from "../components/dashboard/dashboardQueries";
import { ErrorMessage } from "../components/ErrorMessage";
import { useDateFormat } from "../dates";
import { formatMinor, type MoneyFormat } from "../money";
import { useWallet } from "../wallet/WalletProvider";
import { SettingRow } from "./settings/SettingRow";

type Accounts = Map<number, { name: string; currency: MoneyFormat }>;

export function IntegrityRow() {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const { currentWallet } = useWallet();
  const walletId = currentWallet?.id ?? 0;
  const [issues, setIssues] = useState<IntegrityIssue[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  // The issues whose set-aside rows are open.
  const [showIgnored, setShowIgnored] = useState<Set<string>>(new Set());

  const onError = (err: unknown) => setError(err);

  // The variable is the error that led to this check: it stays on the page.
  const run = useMutation({
    mutationFn: async (after: unknown) => ({ after, res: await checkIntegrity(walletId) }),
    onSuccess: ({ after, res }) => {
      setError(after);
      setIssues(res.issues);
      // Settings › Home shows the same check: it now says what this one found.
      qc.setQueryData(["integrity", walletId], res);
    },
    onError,
  });

  // After any change the check runs again; a changed amount or category also
  // refreshes what shows transactions. Null: given up when asked, nothing changed.
  const changed = (res: object | null) => {
    if (!res) return;
    run.mutate(null);
    for (const key of ["register", "accounts", "dashboard"])
      void qc.invalidateQueries({ queryKey: [key, walletId] });
  };

  // 404 or 409: a picked row changed meanwhile, so the list is out of date.
  const onActionError = (err: unknown) => {
    setError(err);
    if (err instanceof ApiError && (err.status === 404 || err.status === 409)) run.mutate(err);
  };

  const askFix = ({ count }: ReconciledCount) =>
    confirm({
      title: t("integrity.fixLockedTitle"),
      body: t("integrity.fixLocked", { count }),
      confirmLabel: t("integrity.fix"),
      careful: true,
    });
  const askEdit = ({ count }: ReconciledCount) =>
    confirm({
      title: t("reconcile.lockedBulkTitle"),
      body: `${t("reconcile.selectedLocked", { count })} ${t("reconcile.lockedBulk")}`,
      confirmLabel: t("reconcile.lockedEditAction"),
      careful: true,
    });
  const fix = useMutation({
    mutationFn: (type: string) =>
      askReconciled((known) => fixIntegrity(walletId, type, known), askFix),
    onSuccess: changed,
    onError,
  });
  const resolve = useMutation({
    mutationFn: (v: { type: string; action: IntegrityAction; ids: number[] }) =>
      askReconciled((known) => resolveIntegrity(walletId, v.type, v.action, v.ids, known), askEdit),
    onSuccess: changed,
    onError: onActionError,
  });
  const move = useMutation({
    mutationFn: (v: { ids: number[]; categoryId: number }) =>
      askReconciled(
        (known) => bulkEditTransactions(walletId, v.ids, "category", v.categoryId, known),
        askEdit,
      ),
    onSuccess: changed,
    onError: onActionError,
  });
  const busy = run.isPending || fix.isPending || resolve.isPending || move.isPending;

  const balances = useQuery(dashboardBalancesQuery(walletId));
  const accounts: Accounts = useMemo(
    () => new Map((balances.data?.accounts ?? []).map((a) => [a.id, a])),
    [balances.data],
  );
  const categories = useQuery({
    queryKey: ["categories", walletId],
    queryFn: () => listCategories(walletId),
    enabled: walletId > 0 && !!issues?.some((i) => i.type === "category_sign"),
  });
  const categoryOptions = useMemo(
    () => categoryOptionsOf(categories.data ?? []),
    [categories.data],
  );

  const toggleIgnored = (type: string) =>
    setShowIgnored((s) => {
      const next = new Set(s);
      if (!next.delete(type)) next.add(type);
      return next;
    });

  // What the check finds opens under its row.
  const found = error != null || issues !== null;
  return (
    <SettingRow
      id="integrity"
      open={found}
      control={
        <Button variant="default" onClick={() => run.mutate(null)} loading={run.isPending}>
          {t("integrity.run")}
        </Button>
      }
    >
      {found && (
        <Stack gap="sm">
          {error != null && (
            <Alert color="red" icon={<IconAlertTriangle size={16} />}>
              <ErrorMessage error={error} />
            </Alert>
          )}

          {issues !== null && issues.every((i) => i.count === 0) && (
            <Alert color="green" icon={<IconCircleCheck size={16} />}>
              {t("integrity.clean")}
            </Alert>
          )}

          {issues && issues.length > 0 && (
            <List
              spacing="md"
              styles={{
                itemWrapper: { display: "flex", alignItems: "flex-start" },
                itemLabel: { flex: 1, minWidth: 0 },
              }}
            >
              {issues.map((issue) => (
                <List.Item
                  key={issue.type}
                  icon={
                    issue.count > 0 ? (
                      <IconAlertTriangle size={16} color="orange" />
                    ) : (
                      <IconCircleCheck size={16} color="var(--mantine-color-dimmed)" />
                    )
                  }
                >
                  <Stack gap="xs">
                    <Group justify="space-between" wrap="nowrap">
                      <div>
                        <Text size="sm">
                          {t(`integrity.types.${issue.type}`, issue.description)}{" "}
                          {issue.count > 0 && (
                            <Badge color="orange" size="sm">
                              {issue.count}
                            </Badge>
                          )}
                        </Text>
                        {issue.count > 0 && (
                          <Text size="xs" c="dimmed">
                            {issue.suggestion}
                          </Text>
                        )}
                      </div>
                      {issue.fixable && issue.count > 0 && (
                        <Button
                          size="xs"
                          variant="light"
                          onClick={() => fix.mutate(issue.type)}
                          loading={fix.isPending}
                          style={{ flexShrink: 0 }}
                        >
                          {t("integrity.fix")}
                        </Button>
                      )}
                    </Group>

                    {issue.rows.length > 0 && (
                      <IssueRows
                        rows={issue.rows}
                        total={issue.count}
                        accounts={accounts}
                        actions={(ids) => {
                          const off = busy || ids.length === 0;
                          const act = (action: IntegrityAction) =>
                            resolve.mutate({ type: issue.type, action, ids });
                          return (
                            <>
                              {issue.type === "category_sign" && (
                                <>
                                  <Button
                                    size="xs"
                                    variant="default"
                                    disabled={off}
                                    onClick={() => act("flip")}
                                  >
                                    {t("integrity.flip")}
                                  </Button>
                                  <Select
                                    size="xs"
                                    w={200}
                                    searchable
                                    disabled={off}
                                    placeholder={t("integrity.moveTo")}
                                    aria-label={t("integrity.moveTo")}
                                    data={categoryOptions}
                                    value={null}
                                    onChange={(v) =>
                                      v && move.mutate({ ids, categoryId: Number(v) })
                                    }
                                  />
                                </>
                              )}
                              <Button
                                size="xs"
                                variant="default"
                                disabled={off}
                                onClick={() => act("ignore")}
                              >
                                {t("integrity.ignore")}
                              </Button>
                            </>
                          );
                        }}
                      />
                    )}

                    {issue.ignoredCount > 0 && (
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        style={{ alignSelf: "flex-start" }}
                        aria-expanded={showIgnored.has(issue.type)}
                        onClick={() => toggleIgnored(issue.type)}
                      >
                        {showIgnored.has(issue.type)
                          ? t("integrity.hideIgnored")
                          : t("integrity.showIgnored", { n: issue.ignoredCount })}
                      </Button>
                    )}
                    {issue.ignoredCount > 0 && showIgnored.has(issue.type) && (
                      <IssueRows
                        rows={issue.ignored}
                        total={issue.ignoredCount}
                        accounts={accounts}
                        actions={(ids) => (
                          <Button
                            size="xs"
                            variant="default"
                            disabled={busy || ids.length === 0}
                            onClick={() =>
                              resolve.mutate({ type: issue.type, action: "unignore", ids })
                            }
                          >
                            {t("integrity.unignore")}
                          </Button>
                        )}
                      />
                    )}
                  </Stack>
                </List.Item>
              ))}
            </List>
          )}
        </Stack>
      )}
    </SettingRow>
  );
}

/**
 * One issue's transactions (#958), each a link that opens it in the register,
 * with a tick to pick it and a select-all; `actions` gets the picked ids. The
 * server sends the newest rows of `total`. A new check (new rows) clears the picks.
 */
export function IssueRows({
  rows,
  total,
  accounts,
  actions,
}: {
  rows: Row[];
  total: number;
  accounts: Accounts;
  actions: (ids: number[]) => ReactNode;
}) {
  const { t } = useTranslation();
  const fmtDate = useDateFormat();
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [seen, setSeen] = useState(rows);
  if (rows !== seen) {
    setSeen(rows);
    setPicked(new Set());
  }
  const ids = rows.filter((r) => picked.has(r.id)).map((r) => r.id);
  const all = ids.length === rows.length;
  const pick = (id: number) =>
    setPicked((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <Stack gap="xs">
      <Group gap="xs">
        <Checkbox
          size="xs"
          label={t("integrity.selectAll")}
          checked={all}
          indeterminate={ids.length > 0 && !all}
          onChange={() => setPicked(all ? new Set() : new Set(rows.map((r) => r.id)))}
          mr="auto"
        />
        {actions(ids)}
      </Group>
      {/* A long list scrolls in its own box, vertically only. */}
      <Stack gap={6} mah={320} style={{ overflowY: "auto" }}>
        {rows.map((r) => {
          const account = accounts.get(r.accountId);
          const name = r.payeeName || r.memo || t("dashboard.base.latest.noPayee");
          const amount = account ? formatMinor(r.amount, account.currency) : "…";
          const category = r.isSplit ? t("transactions.split") : r.categoryName;
          return (
            <Group key={r.id} gap="xs" wrap="nowrap" align="flex-start">
              <Checkbox
                size="xs"
                mt={3}
                checked={picked.has(r.id)}
                onChange={() => pick(r.id)}
                aria-label={t("integrity.selectRow", {
                  name: [name, fmtDate(r.date), amount].join(", "),
                })}
              />
              <Anchor
                component={Link}
                to={`/transactions?account=${r.accountId}&txn=${r.id}`}
                underline="never"
                c="inherit"
                style={{ flex: 1, minWidth: 0 }}
              >
                <Group justify="space-between" wrap="nowrap" gap="xs">
                  <Text size="sm" truncate data-cb-sensitive>
                    {name}
                  </Text>
                  <Text
                    size="sm"
                    data-cb-sensitive
                    style={{ whiteSpace: "nowrap", color: amountColor(r.amount) }}
                  >
                    {amount}
                  </Text>
                </Group>
                <Text size="xs" c="dimmed" truncate data-cb-sensitive>
                  {[fmtDate(r.date), account?.name, category].filter(Boolean).join(" · ")}
                </Text>
              </Anchor>
            </Group>
          );
        })}
      </Stack>
      {total > rows.length && (
        <Text size="xs" c="dimmed">
          {t("integrity.newestOf", { n: rows.length, total })}
        </Text>
      )}
    </Stack>
  );
}
