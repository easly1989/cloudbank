import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import {
  getBalanceReport,
  getStatistics,
  getTrend,
  getVehicleReport,
  listCurrencies,
  listVehicles,
} from "../../api/client";
import { toCivilDate } from "../../civilDate";
import { type MoneyFormat, formatMinor } from "../../money";
import { useToday } from "../../useToday";
import { periodName, periodPhrase } from "../reports/reportContext";
import {
  type Period,
  type ReportState,
  defaultBucket,
  effectivePeriod,
  isCurrentPeriod,
  parseReportState,
  periodOf,
  reportApiParams,
} from "../reports/reportState";
import { BALANCE_BUCKET, baseFmt } from "../reports/reportUtils";

/** The keys that narrow what a report counts (the register's filters, and Balances' accounts). */
const FILTER_KEYS = ["st", "pe", "cat", "tg", "amin", "amax", "q", "hf", "nf", "unc", "xf", "acc"];

export interface ReportHeadline {
  state: ReportState;
  period: Period;
  /**
   * What the figure measures, over when, as the tab's own first card names it
   * ("Spent so far in December 2026"), and how many filters the pin keeps.
   */
  label: string;
  /** The figure the report's first card shows; undefined while read, or when it has none. */
  figure?: string;
  negative: boolean;
  pending: boolean;
  failed: boolean;
}

/**
 * A pinned report's headline (#903): the figure its tab leads with, for the
 * pinned period and filters, read with the tab's own query keys so the two
 * share what they fetch. Spending: the total; Cash flow: what was kept;
 * Balances: today's balance, or the period's end; Vehicle: the cost per km.
 */
export function useReportHeadline(walletId: number, report: string): ReportHeadline {
  const { t, i18n } = useTranslation();
  const today = useToday();
  const state = useMemo(() => parseReportState(new URLSearchParams(report)), [report]);
  const kind = effectivePeriod(state);
  const period = useMemo(
    () => periodOf(kind, state.at, new Date(`${today}T12:00:00`)),
    [kind, state.at, today],
  );
  const params = useMemo(
    () => reportApiParams(state.filters, period, new Date(`${today}T12:00:00`)),
    [state.filters, period, today],
  );
  const on = walletId > 0;
  const tab = state.tab;
  // The tabs' own "today" for their keys.
  const now = toCivilDate(new Date());
  const lang = i18n.language;
  const current = isCurrentPeriod(period, new Date(`${today}T12:00:00`));
  const when = periodPhrase(period, t, lang, "in");
  const measured =
    tab === "spending"
      ? t(`reports.spending.total.${state.type}${current ? "SoFar" : ""}`, { when })
      : tab === "cashflow"
        ? t(current ? "reports.cashflow.keptSoFar" : "reports.cashflow.keptIn", { when })
        : tab === "balances"
          ? !!period.to && period.to < now
            ? periodPhrase(period, t, lang, "atEnd")
            : !!period.from && period.from > now
              ? periodPhrase(period, t, lang, "byEnd")
              : t(
                  state.accounts.length > 0
                    ? "reports.balances.pickedToday"
                    : "reports.balances.allToday",
                )
          : `${t("reports.fuel.costPerKm")} · ${periodName(period, t, lang)}`;
  const params0 = new URLSearchParams(report);
  const filters = FILTER_KEYS.filter((k) => params0.has(k)).length;
  const label =
    filters > 0 ? `${measured} · ${t("dashboard.pins.filters", { count: filters })}` : measured;

  const currencies = useQuery({
    queryKey: ["currencies", walletId],
    queryFn: () => listCurrencies(walletId),
    enabled: on,
    throwOnError: false,
  });
  const fmt: MoneyFormat = useMemo(
    () => baseFmt(currencies.data?.find((c) => c.isBase)),
    [currencies.data],
  );

  const spending = useQuery({
    queryKey: ["statistics", walletId, state.by, state.type, params],
    queryFn: () => getStatistics(walletId, state.by, { ...params, type: state.type }),
    enabled: on && tab === "spending",
    throwOnError: false,
  });

  const flowFuture = !!period.from && period.from > now;
  const flowParams = useMemo(() => {
    const p = { ...params };
    if (!p.to || p.to > now) p.to = now;
    return p;
  }, [params, now]);
  const bucket = state.bucket ?? defaultBucket(period.kind);
  const flow = useQuery({
    queryKey: ["trend", walletId, bucket, "flow", flowParams],
    queryFn: () => getTrend(walletId, bucket, "flow", flowParams),
    enabled: on && tab === "cashflow" && !flowFuture,
    throwOnError: false,
  });

  const balBucket = BALANCE_BUCKET[period.kind];
  const balance = useQuery({
    queryKey: ["balance", walletId, balBucket, state.accounts, period.from, period.to, now],
    queryFn: () =>
      getBalanceReport(walletId, balBucket, state.accounts, period.from, period.to, {
        asOf: now,
        scheduled: true,
      }),
    enabled: on && tab === "balances",
    throwOnError: false,
  });

  const vehicles = useQuery({
    queryKey: ["vehicles", walletId],
    queryFn: () => listVehicles(walletId),
    enabled: on && tab === "vehicle",
    throwOnError: false,
  });
  const list = vehicles.data ?? [];
  const vehicleId =
    state.vehicle !== null && list.some((v) => v.id === state.vehicle)
      ? state.vehicle
      : (list[0]?.id ?? null);
  const vehicle = useQuery({
    queryKey: ["vehicle", walletId, vehicleId, period.from, period.to],
    queryFn: () => getVehicleReport(walletId, vehicleId!, period.from, period.to),
    enabled: on && tab === "vehicle" && vehicleId !== null,
    throwOnError: false,
  });

  const out = { state, period, label, negative: false };
  switch (tab) {
    case "spending": {
      if (!spending.data) return { ...out, pending: spending.isPending, failed: spending.isError };
      return {
        ...out,
        figure: formatMinor(Math.abs(spending.data.total), fmt),
        pending: false,
        failed: false,
      };
    }
    case "cashflow": {
      if (flowFuture) return { ...out, pending: false, failed: false };
      if (!flow.data) return { ...out, pending: flow.isPending, failed: flow.isError };
      let kept = 0;
      for (const s of flow.data.series)
        if (s.key === "in" || s.key === "out") for (const v of s.values) kept += v;
      return {
        ...out,
        figure: `${kept > 0 ? "+" : ""}${formatMinor(kept, fmt)}`,
        negative: kept < 0,
        pending: false,
        failed: false,
      };
    }
    case "balances": {
      const res = balance.data;
      if (!res) return { ...out, pending: balance.isPending, failed: balance.isError };
      const past = !!period.to && period.to < now;
      const future = !!period.from && period.from > now;
      const value = past || future ? (res.total[res.total.length - 1] ?? 0) : res.todayTotal;
      return {
        ...out,
        figure: formatMinor(value, fmt),
        negative: value < 0,
        pending: false,
        failed: false,
      };
    }
    case "vehicle": {
      if (vehicles.data && vehicleId === null) return { ...out, pending: false, failed: false };
      const r = vehicle.data;
      if (!r)
        return {
          ...out,
          pending: vehicles.isPending || vehicle.isPending,
          failed: vehicles.isError || vehicle.isError,
        };
      return {
        ...out,
        figure:
          r.totalDistance > 0 ? formatMinor(Math.round(r.totalCost / r.totalDistance), fmt) : "—",
        pending: false,
        failed: false,
      };
    }
  }
}
