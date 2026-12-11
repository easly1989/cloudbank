import { Button, Stack, UnstyledButton } from "@mantine/core";
import { useDisclosure, useMediaQuery } from "@mantine/hooks";
import { IconArrowsExchange, IconPlus, IconWallet } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import {
  deleteAccount,
  listAccounts,
  listCurrencies,
  listGoals,
  listTemplates,
  type Account,
} from "../api/client";
import { AssetValuationsModal } from "../components/AssetValuationsModal";
import { useConfirm } from "../components/confirmContext";
import { EmptyState } from "../components/EmptyState";
import { Kpi, KpiStrip } from "../components/KpiStrip";
import { PageHeader } from "../components/PageHeader";
import { TransferForm } from "../components/TransferForm";
import { formatMinor, type MoneyFormat } from "../money";
import { useToday } from "../useToday";
import { useWallet } from "../wallet/WalletProvider";
import { buildGroups } from "./accounts/accountList";
import classes from "./accounts/accounts.module.css";
import { AccountSheet } from "./accounts/AccountSheet";
import { AccountPhoneList, AccountTable, type AccountActions } from "./accounts/AccountTable";
import { useDayMonth } from "./categories/labels";
import { useDateFormat } from "../dates";
import { asideByAccount } from "./goals/goalList";
import { notifyError } from "../notifyError";

/**
 * Accounts (#564): every account with what the bank has confirmed, today's
 * balance and the future one, a band per type with its subtotal and the total
 * under them. A click opens the account's register; ⋯ edits it in the sheet
 * beside the page.
 */
export function AccountsPage() {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { currentWallet } = useWallet();
  const walletId = currentWallet?.id ?? 0;
  const phone = useMediaQuery("(max-width: 47.99em)", false, { getInitialValueInEffect: false });
  const dayMonth = useDayMonth(useToday());
  // A phone's dates in the reader's own format, as on its other pages (#923).
  const fmtDate = useDateFormat();
  const day = phone ? fmtDate : dayMonth;

  const accountsQuery = useQuery({
    queryKey: ["accounts", walletId],
    queryFn: () => listAccounts(walletId),
    enabled: walletId > 0,
  });
  const currenciesQuery = useQuery({
    queryKey: ["currencies", walletId],
    queryFn: () => listCurrencies(walletId),
    enabled: walletId > 0,
  });
  // What the goals keep in each account, beside its line (#572).
  const goalsQuery = useQuery({
    queryKey: ["goals", walletId],
    queryFn: () => listGoals(walletId),
    enabled: walletId > 0,
  });
  const accounts = useMemo(() => accountsQuery.data ?? [], [accountsQuery.data]);
  const currencies = useMemo(() => currenciesQuery.data ?? [], [currenciesQuery.data]);
  const closedCount = accounts.filter((a) => a.closed).length;
  const [showClosed, setShowClosed] = useState(false);
  const data = useMemo(
    () => buildGroups(accounts, currencies, showClosed && closedCount > 0),
    [accounts, currencies, showClosed, closedCount],
  );
  const base = currencies.find((c) => c.isBase);
  const baseFormat: MoneyFormat = {
    fracDigits: base?.fracDigits ?? 2,
    decimalChar: base?.decimalChar ?? ".",
    groupChar: base?.groupChar ?? ",",
    symbol: base?.symbol ?? "",
    symbolPrefix: base?.symbolPrefix ?? false,
  };

  const invalidate = () => {
    for (const key of ["accounts", "dashboard", "wallets"])
      void qc.invalidateQueries({ queryKey: key === "wallets" ? [key] : [key, walletId] });
  };
  const remove = useMutation({
    mutationFn: (id: number) => deleteAccount(walletId, id),
    onSuccess: invalidate,
    onError: (err: unknown) => notifyError(err),
  });

  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<Account | null>(null);
  const [valuationsFor, setValuationsFor] = useState<Account | null>(null);
  // The phone's Filters slot holds Transfer (#923): this page has no filters.
  const [transferOpened, transfer] = useDisclosure(false);
  const open = accounts.filter((a) => !a.closed);
  const templatesQuery = useQuery({
    queryKey: ["templates", walletId],
    queryFn: () => listTemplates(walletId),
    enabled: walletId > 0 && transferOpened,
  });

  const actions: AccountActions = {
    onOpen: (a) => navigate(`/transactions?account=${a.id}`),
    onEdit: (a) => {
      setEditing(a);
      setSheetOpen(true);
    },
    onReconcile: (a) => navigate(`/transactions?account=${a.id}&reconcile=1`),
    onValuations: (a) => {
      setSheetOpen(false);
      setValuationsFor(a);
    },
    onDelete: (a) => void askDelete(a),
  };
  const askDelete = async (a: Account) => {
    setSheetOpen(false);
    const ok = await confirm({
      title: t("accounts.confirmDeleteTitle", { name: a.name }),
      body: t("accounts.confirmDeleteBody"),
      confirmLabel: t("accounts.confirmDeleteAction"),
      danger: true,
    });
    if (ok) remove.mutate(a.id);
  };

  if (!currentWallet) return null;

  // One button, shown in the header or in the empty state — never both.
  const openAdd = () => {
    setEditing(null);
    setSheetOpen(true);
  };
  const addButton = (
    <Button leftSection={<IconPlus size={16} />} data-tour="accounts-add" onClick={openAdd}>
      {t("accounts.add")}
    </Button>
  );
  const tableProps = {
    data,
    baseFormat,
    day,
    actions,
    aside: asideByAccount(goalsQuery.data ?? []),
    baseCurrencyId: base?.id,
  };

  return (
    <Stack className={classes.page} gap="md">
      <PageHeader
        tour="accounts"
        title={t("accounts.title")}
        main={accounts.length > 0 ? addButton : undefined}
        bar={{
          main: {
            label: t("accounts.add"),
            short: t("transactions.addShort"),
            icon: IconPlus,
            onClick: openAdd,
            tour: "accounts-add",
          },
          filters: {
            label: t("transfers.add"),
            icon: IconArrowsExchange,
            disabled: open.length < 2,
            onClick: transfer.open,
          },
        }}
      />

      {accounts.length === 0 && accountsQuery.isSuccess && (
        <EmptyState
          icon={IconWallet}
          message={t("accounts.empty")}
          hint={t("accounts.emptyHint")}
          action={addButton}
        />
      )}

      {accounts.length > 0 && phone && (
        // The three totals first, today's leading (the #824 mockup).
        <KpiStrip phoneLead>
          <Kpi
            label={t("accounts.col.today")}
            value={formatMinor(data.total.today, baseFormat)}
            sub={t("accounts.fig.todaySub", { count: data.counted })}
            testId="accounts-today"
          />
          <Kpi
            label={t("accounts.col.reconciled")}
            value={formatMinor(data.total.reconciled, baseFormat)}
            sub={t("accounts.fig.reconciledSub")}
          />
          <Kpi
            label={t("accounts.col.future")}
            value={formatMinor(data.total.future, baseFormat)}
            sub={t("accounts.fig.futureSub")}
          />
        </KpiStrip>
      )}

      {accounts.length > 0 && (
        <>
          {!phone && (
            <span className={classes.line}>
              {t("accounts.line")}
              {data.converted && base && ` ${t("accounts.lineConverted", { code: base.isoCode })}`}
            </span>
          )}
          {closedCount > 0 && (
            <div className={classes.bar}>
              <UnstyledButton
                className={classes.chip}
                aria-pressed={showClosed}
                onClick={() => setShowClosed((v) => !v)}
              >
                {t("accounts.closed")}
                <em>{closedCount}</em>
              </UnstyledButton>
            </div>
          )}
          {phone ? <AccountPhoneList {...tableProps} /> : <AccountTable {...tableProps} />}
          {phone && (
            <p className={classes.phoneHint}>
              {t("accounts.phoneHint")}
              {data.converted && base && ` ${t("accounts.lineConverted", { code: base.isoCode })}`}
            </p>
          )}
        </>
      )}

      <AccountSheet
        opened={sheetOpen}
        onClose={() => setSheetOpen(false)}
        walletId={walletId}
        editing={editing}
        currencies={currencies}
        day={day}
        onSaved={invalidate}
        actions={actions}
      />

      <TransferForm
        opened={transferOpened}
        onClose={transfer.close}
        walletId={walletId}
        accounts={open}
        editingId={null}
        onSaved={invalidate}
        templates={(templatesQuery.data ?? []).filter((tpl) => tpl.isTransfer)}
        onTemplateSaved={() => void qc.invalidateQueries({ queryKey: ["templates", walletId] })}
      />

      {valuationsFor && (
        <AssetValuationsModal
          opened
          onClose={() => setValuationsFor(null)}
          walletId={walletId}
          account={valuationsFor}
        />
      )}
    </Stack>
  );
}
