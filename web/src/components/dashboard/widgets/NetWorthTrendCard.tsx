import { Card, Group, Text, Title } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import type { EChartsOption } from "echarts";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { getBalanceReport } from "../../../api/client";
import { formatAxisMinor, formatMinor } from "../../../money";
import { useChartColors } from "../../../chartPalette";
import { Chart } from "../../Chart";
import { civilLabel } from "../base/sectionCharts";
import { trailingYearBounds } from "./shared";
import { negativeOnlyColor } from "../../../amountTone";

// NetWorthTrendCard plots total net worth (the sum of every account's balance,
// so liabilities net out) over the last ~12 months, from the balance report.
export function NetWorthTrendCard({ walletId }: { walletId: number }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { from, to } = useMemo(() => trailingYearBounds(), []);
  const q = useQuery({
    queryKey: ["balance", walletId, "month", [], from, to],
    queryFn: () => getBalanceReport(walletId, "month", [], from, to),
    enabled: walletId > 0,
  });
  const result = q.data;
  // See BalanceSparklineCard: a fresh `?? []` each render made both memos below
  // recompute on every render.
  const buckets = useMemo(() => result?.buckets ?? [], [result]);
  const base = result?.currency ?? undefined;
  // Net worth per bucket = sum of every account's running balance at that bucket.
  const net = useMemo(
    () =>
      buckets.map((_, i) => (result?.series ?? []).reduce((s, ser) => s + (ser.values[i] ?? 0), 0)),
    [result, buckets],
  );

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
        data: buckets.map((b) => civilLabel(b, lang, { month: "long", year: "numeric" })),
        axisTick: { show: false },
        axisLabel: {
          hideOverlap: true,
          formatter: (_: string, i: number) => civilLabel(buckets[i], lang, { month: "short" }),
        },
      },
      yAxis: {
        type: "value",
        axisLabel: { formatter: (v: number) => (base ? formatAxisMinor(v, base) : String(v)) },
      },
      series: [
        {
          type: "line",
          step: "end",
          symbol: net.length === 1 ? "circle" : "none",
          areaStyle: {},
          color: colors.accent,
          data: net,
        },
      ],
    }),
    [buckets, net, base, colors, lang],
  );

  const latest = net.length > 0 ? net[net.length - 1] : undefined;
  return (
    <Card withBorder>
      <Group justify="space-between" mb="xs" wrap="nowrap" gap="xs">
        <Title order={4}>{t("dashboard.netWorth")}</Title>
        {base && latest != null && (
          <Text data-cb-sensitive size="sm" fw={700} c={negativeOnlyColor(latest)}>
            {formatMinor(latest, base)}
          </Text>
        )}
      </Group>
      {buckets.length === 0 ? (
        <Text c="dimmed" size="sm">
          {t("dashboard.noData")}
        </Text>
      ) : (
        <Chart option={option} height={220} />
      )}
    </Card>
  );
}
