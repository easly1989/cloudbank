import type { EChartsOption } from "echarts";

import type { ChartColors } from "../../../chartPalette";
import { toCivilDate } from "../../../civilDate";
import { CHART_MOTION } from "../../chartStyle";

// The accounts section's sparkline (#815), shared with an account's pin (#903).

/** An account's last twelve months as a step line, its rows 80 ms apart (#815). */
export function sparkOption(
  values: number[],
  row: number,
  negative: boolean,
  colors: ChartColors,
): EChartsOption {
  const line = negative ? colors.out : colors.muted;
  const delay = row * 80;
  return {
    grid: { left: 1, right: 4, top: 4, bottom: 4 },
    xAxis: { type: "category", show: false, boundaryGap: false, data: values.map((_, i) => i) },
    yAxis: { type: "value", show: false, scale: true },
    series: [
      {
        type: "line",
        step: "end",
        symbol: "none",
        data: values,
        lineStyle: { color: line, width: 1.5 },
        areaStyle: { origin: "start" },
        animationDelay: delay,
      },
      {
        type: "line",
        symbol: "circle",
        symbolSize: 5,
        lineStyle: { width: 0 },
        animationDelay: delay + CHART_MOTION.line,
        data: values.map((v, i) =>
          i === values.length - 1
            ? { value: v, itemStyle: { color: negative ? colors.out : colors.ink } }
            : null,
        ),
      },
    ],
  };
}

/** The first day of the month 11 months back, and today: twelve monthly buckets. */
export function lastTwelveMonths(): { from: string; to: string } {
  const now = new Date();
  return {
    from: toCivilDate(new Date(now.getFullYear(), now.getMonth() - 11, 1)),
    to: toCivilDate(now),
  };
}
