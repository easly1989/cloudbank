import {
  ActionIcon,
  Badge,
  Button,
  Drawer,
  Menu,
  SegmentedControl,
  Stack,
  Tabs,
  Tooltip,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import {
  IconBookmark,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconDots,
  IconFileSpreadsheet,
  IconFilter,
  IconPhoto,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";

import { listCategories, listCurrencies, listPayees, listTags } from "../api/client";
import { FilterChips, type FilterChip } from "../components/FilterChips";
import { PageHeader } from "../components/PageHeader";
import { reportPin } from "../components/dashboard/pins";
import { usePin } from "../components/dashboard/usePin";
import { PhoneChoiceSheet } from "../components/PhoneChoiceSheet";
import { BalancesTab } from "../components/reports/BalancesTab";
import { CashFlowTab } from "../components/reports/CashFlowTab";
import { SavedViewsModal } from "../components/reports/SavedViewsModal";
import { SpendingTab } from "../components/reports/SpendingTab";
import { VehicleTab } from "../components/reports/VehicleTab";
import {
  type ReportContext,
  type ReportExport,
  periodName,
  toCsv,
} from "../components/reports/reportContext";
import {
  PERIOD_KINDS,
  type PeriodKind,
  REPORT_TABS,
  REPORT_TRANSFERS,
  type ReportState,
  type ReportTab,
  effectivePeriod,
  isCurrentPeriod,
  parseReportState,
  periodOf,
  reportApiParams,
  reportStateToParams,
  shiftPeriod,
} from "../components/reports/reportState";
import { baseFmt } from "../components/reports/reportUtils";
import classes from "../components/reports/reports.module.css";
import { useToday } from "../useToday";
import { useWallet } from "../wallet/WalletProvider";
import { RegisterFilters } from "./RegisterFilters";
import reg from "./RegisterPhone.module.css";
import { type Filters, activeFilters } from "./registerFilterModel";

// The reports: one period bar and one set of filters for every tab, each tab
// answering its own question first (#488). Everything the page shows lives in
// the URL, so a report reloads, shares and saves exactly as it looks.
export function ReportsPage() {
  const { t, i18n } = useTranslation();
  const { currentWallet } = useWallet();
  const walletId = currentWallet?.id ?? 0;
  const isPhone = useMediaQuery("(max-width: 47.99em)") ?? false;
  // Re-render at midnight, so "today" and the current period move with the day.
  const today = useToday();

  const [searchParams, setSearchParams] = useSearchParams();
  const state = useMemo(() => parseReportState(searchParams), [searchParams]);
  const set = useCallback(
    (patch: Partial<ReportState>) =>
      setSearchParams(reportStateToParams({ ...state, ...patch }), { replace: true }),
    [state, setSearchParams],
  );

  const kind = effectivePeriod(state);
  // Midday of the reactive today: the current period and "hide future" move
  // with it, and no timezone edge can tip it into the day before.
  const period = useMemo(
    () => periodOf(kind, state.at, new Date(`${today}T12:00:00`)),
    [kind, state.at, today],
  );
  const params = useMemo(
    () => reportApiParams(state.filters, period, new Date(`${today}T12:00:00`)),
    [state.filters, period, today],
  );

  const currencies = useQuery({
    queryKey: ["currencies", walletId],
    queryFn: () => listCurrencies(walletId),
    enabled: walletId > 0,
  });
  const fmt = useMemo(() => baseFmt(currencies.data?.find((c) => c.isBase)), [currencies.data]);
  const payees = useQuery({ queryKey: ["payees", walletId], queryFn: () => listPayees(walletId) });
  const categories = useQuery({
    queryKey: ["categories", walletId],
    queryFn: () => listCategories(walletId),
  });
  const tags = useQuery({ queryKey: ["tags", walletId], queryFn: () => listTags(walletId) });

  const exportRef = useRef<ReportExport | null>(null);
  const [exportable, setExportable] = useState<{ rows: boolean; png: boolean }>({
    rows: false,
    png: false,
  });
  const setExport = useCallback((e: ReportExport | null) => {
    exportRef.current = e;
    setExportable((prev) => {
      const next = { rows: !!e?.rows, png: !!e?.png };
      return prev.rows === next.rows && prev.png === next.png ? prev : next;
    });
  }, []);

  // Pin to dashboard (#903): the report as it is now, period and filters too.
  const pin = usePin({ kind: "report", report: reportPin(state) });

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [viewsOpen, setViewsOpen] = useState(false);
  const [spanOpen, setSpanOpen] = useState(false);

  if (!currentWallet) return null;

  const ctx: ReportContext = {
    walletId,
    state,
    set,
    period,
    current: isCurrentPeriod(period),
    params,
    fmt,
    isPhone,
    setExport,
  };

  const arrow = (delta: 1 | -1) => (
    <ActionIcon
      variant={isPhone ? "subtle" : "default"}
      color={isPhone ? "gray" : undefined}
      size={isPhone ? 44 : 32}
      aria-label={t(delta < 0 ? "reports.period.previous" : "reports.period.next")}
      onClick={() => set({ at: shiftPeriod(kind, state.at, delta) })}
    >
      {delta < 0 ? (
        <IconChevronLeft size={isPhone ? 20 : 16} />
      ) : (
        <IconChevronRight size={isPhone ? 20 : 16} />
      )}
    </ActionIcon>
  );

  const download = (href: string, file: string) => {
    const a = document.createElement("a");
    a.href = href;
    a.download = file;
    a.click();
  };
  const downloadCsv = () => {
    const e = exportRef.current;
    if (!e?.rows) return;
    const url = URL.createObjectURL(
      new Blob([toCsv(e.rows())], { type: "text/csv;charset=utf-8" }),
    );
    download(url, `${e.name}.csv`);
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const downloadPng = () => {
    const e = exportRef.current;
    const url = e?.png?.();
    if (e && url) download(url, `${e.name}.png`);
  };

  const chips = reportChips(state.filters, t, {
    payee: payees.data?.find((p) => p.id === state.filters.payeeId)?.name,
    category: categories.data?.find((c) => c.id === state.filters.categoryId)?.name,
  });
  const setFilters = (filters: Filters) => set({ filters });
  const chipItems: FilterChip[] = chips.map((c) => ({
    id: c.id,
    label: c.label,
    onRemove: () => setFilters(c.clear(state.filters)),
  }));

  return (
    <Stack className={classes.page}>
      <PageHeader
        tour="reports"
        title={t("reports.title")}
        actions={
          // Six pinned: off, and the tooltip says why. Mantine's data-disabled
          // keeps it focusable, so the tooltip shows from the keyboard too.
          <Tooltip label={pin.fullHint} disabled={!pin.full}>
            <Button
              variant={pin.pinned ? "light" : "default"}
              leftSection={<pin.Icon size={16} />}
              onClick={pin.full ? undefined : pin.toggle}
              disabled={!pin.ready}
              data-disabled={pin.full || undefined}
              aria-disabled={pin.full || undefined}
              data-testid="pin-toggle"
            >
              {pin.label}
            </Button>
          </Tooltip>
        }
        bar={{
          filters: {
            label: t("reports.filters"),
            icon: IconFilter,
            count: chips.length,
            onClick: () => setFiltersOpen(true),
          },
          more: [
            {
              label: pin.label,
              icon: pin.Icon,
              onClick: pin.toggle,
              disabled: !pin.ready || pin.full,
              hint: pin.full ? pin.fullHint : undefined,
            },
            {
              label: t("reports.views.menu"),
              icon: IconBookmark,
              onClick: () => setViewsOpen(true),
              tour: "reports-more",
            },
            {
              label: t("reports.exportCsv"),
              icon: IconFileSpreadsheet,
              disabled: !exportable.rows,
              onClick: downloadCsv,
            },
            {
              label: t("reports.exportPng"),
              icon: IconPhoto,
              disabled: !exportable.png,
              onClick: downloadPng,
            },
          ],
        }}
      />

      {!isPhone && (
        <div className={classes.bar} data-tour="reports-period">
          <SegmentedControl
            className={classes.span}
            size="sm"
            aria-label={t("reports.period.span")}
            value={kind}
            onChange={(v) => set({ period: v as PeriodKind, at: state.at })}
            data={PERIOD_KINDS.map((k) => ({ value: k, label: t(`reports.period.${k}`) }))}
          />
          {kind !== "all" && (
            <div className={classes.stepper}>
              {arrow(-1)}
              <span className={classes.stepLabel} aria-live="polite" data-testid="report-period">
                {periodName(period, t, i18n.language)}
              </span>
              {arrow(1)}
            </div>
          )}
          <span className={classes.spacer} />
          <Button
            variant="default"
            leftSection={<IconFilter size={16} />}
            rightSection={
              chips.length > 0 ? (
                <Badge size="sm" circle>
                  {chips.length}
                </Badge>
              ) : undefined
            }
            onClick={() => setFiltersOpen(true)}
          >
            {t("reports.filters")}
          </Button>
          <Menu position="bottom-end" withinPortal>
            <Menu.Target>
              <ActionIcon
                variant="default"
                size={36}
                aria-label={t("reports.more")}
                data-tour="reports-more"
              >
                <IconDots size={18} />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item
                leftSection={<IconBookmark size={16} />}
                onClick={() => setViewsOpen(true)}
              >
                {t("reports.views.menu")}
              </Menu.Item>
              <Menu.Divider />
              <Menu.Item
                leftSection={<IconFileSpreadsheet size={16} />}
                disabled={!exportable.rows}
                onClick={downloadCsv}
              >
                {t("reports.exportCsv")}
              </Menu.Item>
              <Menu.Item
                leftSection={<IconPhoto size={16} />}
                disabled={!exportable.png}
                onClick={downloadPng}
              >
                {t("reports.exportPng")}
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        </div>
      )}

      {/* The register's rule (#502): the count on the button always, the chips
          where there is room — on a phone, at the head of the filter sheet. */}
      {!isPhone && <FilterChips chips={chipItems} />}

      <Tabs
        value={state.tab}
        onChange={(v) => v && set({ tab: v as ReportTab })}
        keepMounted={false}
        variant={isPhone ? "pills" : undefined}
      >
        <Tabs.List
          data-tour="reports-tabs"
          className={isPhone ? `${reg.bleed} ${classes.phoneTabs}` : classes.tabList}
          grow={isPhone}
        >
          {REPORT_TABS.map((tab) => (
            <Tabs.Tab key={tab} value={tab}>
              {/* A phone's four tabs fit one line, down to 320px (#924). */}
              {t(
                isPhone && tab === "cashflow"
                  ? "reports.tabs.cashflowShort"
                  : `reports.tabs.${tab}`,
              )}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        {/* A phone (#924, Reports A of #824): the tabs, then the period band
            edge to edge, the span picked from a sheet; the filters and the
            downloads are in the bottom bar. */}
        {isPhone && (
          <div className={`${reg.edge} ${reg.period}`} data-tour="reports-period">
            <Button
              variant="subtle"
              color="gray"
              h={44}
              px={10}
              className={classes.phoneSpan}
              rightSection={<IconChevronDown size={16} />}
              aria-label={`${t("reports.period.span")}: ${t(`reports.period.${kind}`)}`}
              aria-haspopup="dialog"
              onClick={() => setSpanOpen(true)}
            >
              {t(`reports.period.${kind}`)}
            </Button>
            {kind !== "all" && arrow(-1)}
            <span className={reg.periodName} aria-live="polite" data-testid="report-period">
              {periodName(period, t, i18n.language, false, true)}
            </span>
            {kind !== "all" && arrow(1)}
          </div>
        )}
        <Tabs.Panel value="spending" pt="lg">
          <SpendingTab ctx={ctx} />
        </Tabs.Panel>
        <Tabs.Panel value="cashflow" pt="lg">
          <CashFlowTab ctx={ctx} />
        </Tabs.Panel>
        <Tabs.Panel value="balances" pt="lg">
          <BalancesTab ctx={ctx} />
        </Tabs.Panel>
        <Tabs.Panel value="vehicle" pt="lg">
          <VehicleTab ctx={ctx} />
        </Tabs.Panel>
      </Tabs>

      {isPhone && (
        <PhoneChoiceSheet
          opened={spanOpen}
          onClose={() => setSpanOpen(false)}
          title={t("reports.period.span")}
          options={PERIOD_KINDS.map((k) => ({ value: k, label: t(`reports.period.${k}`) }))}
          value={kind}
          onChange={(v) => set({ period: v as PeriodKind, at: state.at })}
        />
      )}

      <Drawer
        opened={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        position={isPhone ? "bottom" : "right"}
        size={isPhone ? "85%" : 380}
        title={t("reports.filters")}
      >
        <Stack gap="sm">
          {isPhone && <FilterChips chips={chipItems} />}
          <RegisterFilters
            filters={state.filters}
            onChange={setFilters}
            payees={payees.data ?? []}
            categories={categories.data ?? []}
            tags={tags.data ?? []}
            fmt={fmt}
            dates={false}
          />
          {isPhone && (
            <Button fullWidth onClick={() => setFiltersOpen(false)}>
              {t("actions.done")}
            </Button>
          )}
        </Stack>
      </Drawer>

      <SavedViewsModal
        opened={viewsOpen}
        onClose={() => setViewsOpen(false)}
        walletId={walletId}
        search={searchParams.toString()}
        onOpen={(search) => {
          setSearchParams(new URLSearchParams(search), { replace: true });
          setViewsOpen(false);
        }}
      />
    </Stack>
  );
}

interface ReportChip {
  id: string;
  label: string;
  clear: (f: Filters) => Filters;
}

// The register's chips, told the reports' two differences: the period bar owns
// the dates, and leaving transfers out is the default, so only including them
// needs a chip.
function reportChips(
  f: Filters,
  t: (k: string) => string,
  names: { payee?: string; category?: string },
): ReportChip[] {
  const out: ReportChip[] = [];
  for (const c of activeFilters(f)) {
    if (c.id === "preset") continue;
    if (c.id === "transfers") {
      if (f.transfers === REPORT_TRANSFERS) continue;
      out.push({
        id: c.id,
        label: t(`reports.chip.transfers.${f.transfers}`),
        clear: (x) => ({ ...x, transfers: REPORT_TRANSFERS }),
      });
      continue;
    }
    const value =
      c.value ??
      (c.id === "payee" ? names.payee : c.id === "category" ? names.category : undefined);
    out.push({
      id: c.id,
      label: value ? `${t(c.labelKey)}: ${value}` : t(c.labelKey),
      clear: c.clear,
    });
  }
  // "transfers: all" is not a register facet: activeFilters leaves it out.
  if (f.transfers === "all" && !out.some((c) => c.id === "transfers")) {
    out.push({
      id: "transfers",
      label: t("reports.chip.transfers.all"),
      clear: (x) => ({ ...x, transfers: REPORT_TRANSFERS }),
    });
  }
  return out;
}
