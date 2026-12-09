import { Card, Group, SegmentedControl, Select, Text, Title } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import type { EChartsOption } from "echarts";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { getCashflowForecast, listAccounts } from "../../../api/client";
import { formatAxisMinor, formatMinor } from "../../../money";
import { useChartColors } from "../../../chartPalette";
import { Chart } from "../../Chart";
import { civilLabel } from "../base/sectionCharts";
import { attentionColor } from "../../../amountTone";

const HORIZONS = [30, 60, 90] as const;

// CashflowForecastCard projects a chosen account's balance forward, applying
// future-dated transactions and simulated schedule occurrences. A dashed line
// marks the account minimum; the ending balance turns red if it dips below it.
export function CashflowForecastCard({
  walletId,
  config,
  onConfig,
}: {
  walletId: number;
  config: { accountId?: number; days?: number };
  onConfig: (c: { accountId?: number; days?: number }) => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const days = config.days ?? 90;
  const accountsQ = useQuery({
    queryKey: ["accounts", walletId],
    queryFn: () => listAccounts(walletId),
    enabled: walletId > 0,
  });
  const accounts = accountsQ.data ?? [];
  const account = accounts.find((a) => a.id === config.accountId) ?? accounts[0];

  const q = useQuery({
    queryKey: ["cashflow", walletId, account?.id, days],
    queryFn: () => getCashflowForecast(walletId, account!.id, days),
    enabled: walletId > 0 && !!account,
  });
  // See BalanceSparklineCard: a fresh `?? []` each render made the chart
  // option's useMemo a no-op.
  const data = q.data;
  const dates = useMemo(() => data?.dates ?? [], [data]);
  const balances = useMemo(() => data?.balances ?? [], [data]);
  const base = data?.currency ?? undefined;
  const minimum = data?.minimum ?? 0;
  const low = balances.length ? Math.min(...balances) : 0;
  const ending = balances.length ? balances[balances.length - 1] : undefined;
  const breaches = balances.length > 0 && low < minimum;

  const colors = useChartColors();
  const option: EChartsOption = useMemo(
    () => ({
      tooltip: {
        trigger: "axis",
        valueFormatter: (v: unknown) =>
          base ? formatMinor(typeof v === "number" ? v : Number(v) || 0, base) : String(v),
      },
      grid: { left: 8, right: 12, top: 12, bottom: 24, containLabel: true },
      xAxis: {
        type: "category",
        data: dates.map((d) => civilLabel(d, lang, { day: "numeric", month: "short" })),
        axisTick: { show: false },
        axisLabel: { hideOverlap: true },
      },
      yAxis: {
        type: "value",
        scale: true,
        axisLabel: { formatter: (v: number) => (base ? formatAxisMinor(v, base) : String(v)) },
      },
      series: [
        {
          type: "line",
          step: "end",
          symbol: "none",
          areaStyle: {},
          color: breaches ? colors.out : colors.accent,
          data: balances,
          markLine:
            minimum !== 0
              ? {
                  symbol: "none",
                  data: [{ yAxis: minimum, lineStyle: { type: "dashed", color: colors.out } }],
                }
              : undefined,
        },
      ],
    }),
    [dates, balances, base, minimum, breaches, colors, lang],
  );

  return (
    <Card withBorder>
      <Group justify="space-between" mb="xs" wrap="nowrap" gap="xs">
        <Title order={4}>{t("dashboard.cashflow")}</Title>
        <Group gap="xs" wrap="nowrap">
          <SegmentedControl
            size="xs"
            value={String(days)}
            onChange={(v) => onConfig({ ...config, days: Number(v) })}
            data={HORIZONS.map((h) => ({ value: String(h), label: `${h}d` }))}
          />
          {accounts.length > 0 && (
            <Select
              aria-label={t("dashboard.selectAccount")}
              data={accounts.map((a) => ({ value: String(a.id), label: a.name }))}
              value={account ? String(account.id) : null}
              onChange={(v) => v && onConfig({ ...config, accountId: Number(v) })}
              allowDeselect={false}
              size="xs"
              w={140}
            />
          )}
        </Group>
      </Group>
      {account && balances.length > 0 ? (
        <>
          <Text data-cb-sensitive fw={700} size="lg" c={breaches ? attentionColor : undefined}>
            {base && ending != null ? formatMinor(ending, base) : "—"}
          </Text>
          <Chart option={option} height={200} />
        </>
      ) : (
        <Text c="dimmed" size="sm">
          {t("dashboard.noData")}
        </Text>
      )}
    </Card>
  );
}
