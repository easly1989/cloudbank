import type { EChartsOption } from "echarts";
import { describe, expect, it } from "vitest";

import { applyChartStyle, CHART_MOTION } from "./chartStyle";

type Dict = Record<string, unknown>;
const ctx = (reduced = false) => ({
  reduced,
  dark: false,
  lang: "en",
  words: {
    change: (change: string, label: string) => `${change} on ${label}`,
    same: (label: string) => `same as ${label}`,
  },
});
const money = (v: unknown) => `€${Number(v)}`;
const option = (): EChartsOption => ({
  tooltip: { trigger: "axis", valueFormatter: money },
  xAxis: { type: "category", data: ["Oct", "Nov", "Dec\nso far"] },
  yAxis: { type: "value" },
  series: [
    { name: "In", type: "bar", data: [100, 150, { value: 20, partial: true } as never] },
    { name: "Out", type: "bar", data: [80, 80, { value: 10, partial: true } as never] },
    {
      name: "Balance",
      type: "line",
      areaStyle: {},
      lineStyle: { color: "#1C46AE" },
      data: [500, 450, 470],
    },
  ],
});
const tip = (o: EChartsOption, dataIndex: number) => {
  const t = (o as unknown as Dict).tooltip as Dict;
  const params = [0, 1, 2].map((seriesIndex) => ({
    seriesIndex,
    dataIndex,
    seriesName: ["In", "Out", "Balance"][seriesIndex],
    axisValueLabel: ["Oct", "Nov", "Dec\nso far"][dataIndex],
    marker: "",
  }));
  return (t.formatter as (p: unknown) => string)(params).replace(/<[^>]+>/g, "|");
};

describe("applyChartStyle", () => {
  it("staggers bars, draws lines longer and fills under them", () => {
    const o = applyChartStyle(option(), ctx()) as unknown as Dict;
    const [inc, out, line] = o.series as Dict[];
    expect(o.animationDuration).toBe(CHART_MOTION.enter);
    expect((inc.animationDelay as (i: number) => number)(2)).toBe(90);
    expect((out.animationDelay as (i: number) => number)(0)).toBe(CHART_MOTION.stagger / 2);
    expect(line.animationDuration).toBe(CHART_MOTION.line);
    const stops = ((line.areaStyle as Dict).color as Dict).colorStops as Dict[];
    expect(stops.map((s) => s.color)).toEqual(["rgba(28,70,174,0.3)", "rgba(28,70,174,0.02)"]);
  });

  it("compares each figure with the bucket before, except a running one", () => {
    const o = applyChartStyle(option(), ctx());
    const nov = tip(o, 1);
    expect(nov).toContain("+50% on Oct");
    expect(nov).toContain("same as Oct");
    expect(nov).toContain("€-50 on Oct");
    expect(tip(o, 2)).toContain("Dec, so far");
    expect(tip(o, 2)).not.toContain("%");
    expect(tip(o, 2)).toContain("+€20 on Nov");
  });

  it("keeps still under reduced motion", () => {
    const o = applyChartStyle(option(), ctx(true)) as unknown as Dict;
    expect(o.animation).toBe(false);
    expect((o.tooltip as Dict).transitionDuration).toBe(0);
    expect(((o.series as Dict[])[0] as Dict).animationDelay).toBeUndefined();
  });
});
