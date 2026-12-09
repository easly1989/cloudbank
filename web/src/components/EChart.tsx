import { useComputedColorScheme } from "@mantine/core";
import type { EChartsOption } from "echarts";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TitleComponent,
  TooltipComponent,
} from "echarts/components";
// `use` is aliased so eslint's react-hooks rule doesn't mistake it for React's
// `use` hook (ECharts' use() registers renderers/charts at module load).
import { init, use as registerEcharts, type ECharts } from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import { usePrefersReducedMotion } from "../motion";
import { usePrivacy } from "../privacy";
import { applyPrivacy } from "./chartPrivacy";
import { applyChartStyle } from "./chartStyle";

// Register only the chart types and components the app actually uses, so the
// bundle doesn't pull in the whole ECharts library (saves ~400 KB of JS versus
// `import * as echarts from "echarts"`). Add to this list if a new chart/feature
// is introduced.
registerEcharts([
  BarChart,
  LineChart,
  PieChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  TitleComponent,
  MarkLineComponent,
  CanvasRenderer,
]);

export interface ChartHandle {
  /** Returns the chart as a PNG data URL (for export). */
  getPng: () => string | undefined;
}

type Dict = Record<string, unknown>;
const asDict = (v: unknown): Dict => (v && typeof v === "object" ? (v as Dict) : {});

// Inject theme-aware text/line colours so legends, axis labels and the default
// text are readable in both light and dark mode. Only components actually
// present in the option are touched (so a pie chart never grows phantom axes),
// and any explicit per-option colour wins over the default.
function applyChartTheme(option: EChartsOption, dark: boolean): EChartsOption {
  const text = dark ? "#c1c2c5" : "#373a40";
  const line = dark ? "#373a40" : "#ced4da";
  const split = dark ? "#2c2e33" : "#e9ecef";

  const themeLegend = (legend: unknown): unknown => {
    const one = (l: Dict): Dict => ({ ...l, textStyle: { color: text, ...asDict(l.textStyle) } });
    return Array.isArray(legend) ? legend.map((l) => one(asDict(l))) : one(asDict(legend));
  };
  const themeAxis = (axis: unknown): unknown => {
    const one = (a: Dict): Dict => ({
      ...a,
      axisLabel: { color: text, ...asDict(a.axisLabel) },
      axisLine: {
        ...asDict(a.axisLine),
        lineStyle: { color: line, ...asDict(asDict(a.axisLine).lineStyle) },
      },
      splitLine: {
        ...asDict(a.splitLine),
        lineStyle: { color: split, ...asDict(asDict(a.splitLine).lineStyle) },
      },
    });
    return Array.isArray(axis) ? axis.map((a) => one(asDict(a))) : one(asDict(axis));
  };

  const o = option as unknown as Dict;
  const themed: Dict = { ...o, textStyle: { color: text, ...asDict(o.textStyle) } };
  if (o.legend) themed.legend = themeLegend(o.legend);
  if (o.xAxis) themed.xAxis = themeAxis(o.xAxis);
  if (o.yAxis) themed.yAxis = themeAxis(o.yAxis);
  return themed as unknown as EChartsOption;
}

export interface ChartProps {
  option: EChartsOption;
  height?: number;
  onSelect?: (key: string) => void;
  /** What the chart shows, for a screen reader; the figures beside it carry the rest. */
  label?: string;
  /** Its categories are payees, hidden in privacy mode like its figures (#626). */
  namesPrivate?: boolean;
}

// EChart is a thin React wrapper over ECharts: it renders an option, resizes with
// its container, forwards slice/bar clicks, and exposes a PNG data URL. Pages
// use it through Chart, which loads it with the first chart that shows.
export default forwardRef<ChartHandle, ChartProps>(function EChart(
  { option, height = 360, onSelect, label, namesPrivate = false },
  ref,
) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<ECharts | null>(null);
  // Re-theme (and re-render) the option whenever the colour scheme changes so
  // chart text stays readable after a light/dark toggle.
  const scheme = useComputedColorScheme("light");
  const hidden = usePrivacy();
  const reduced = usePrefersReducedMotion();
  const { t, i18n } = useTranslation();
  const themed = useMemo(() => {
    const dark = scheme === "dark";
    const styled = applyChartStyle(applyChartTheme(option, dark), {
      reduced,
      dark,
      lang: i18n.language,
      words: {
        change: (change, label) => t("charts.change", { change, label }),
        same: (label) => t("charts.same", { label }),
      },
    });
    return hidden ? applyPrivacy(styled, namesPrivate) : styled;
  }, [option, scheme, hidden, namesPrivate, reduced, t, i18n.language]);
  // A new period or account moves the series it already drew (#815); a new
  // scheme, privacy or motion setting, or other series, draws the chart afresh.
  const drawn = useRef("");
  const fit = useRef<() => void>(() => {});

  useImperativeHandle(ref, () => ({
    // The card's own ground: on white, the dark scheme's light text disappears.
    getPng: () =>
      chart.current?.getDataURL({
        pixelRatio: 2,
        backgroundColor: scheme === "dark" ? "#161c25" : "#fff",
      }),
  }));

  useEffect(() => {
    if (!el.current) return;
    const box = el.current;
    const instance = init(box);
    chart.current = instance;
    // resize() redraws with no animation, so a call at the same size would cut
    // the entry short (#816): only a real change of size gets one.
    const onResize = () => {
      if (box.clientWidth !== instance.getWidth() || box.clientHeight !== instance.getHeight()) {
        instance.resize();
      }
    };
    fit.current = onResize;
    window.addEventListener("resize", onResize);
    // ECharts measures its container at init; if the container isn't laid out
    // yet (e.g. a chart inside a freshly-opened tab) it renders 0×0 and stays
    // blank until a window resize. A ResizeObserver re-fits the chart whenever
    // the container's own size changes, so it appears as soon as it's visible.
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(onResize);
      ro.observe(box);
    }
    return () => {
      window.removeEventListener("resize", onResize);
      ro?.disconnect();
      instance.dispose();
      chart.current = null;
      fit.current = () => {};
    };
  }, []);

  useEffect(() => {
    const instance = chart.current;
    if (!instance) return;
    // A merge keeps whatever the new option leaves out (an old mark line, say),
    // so the keys each part sets are in the shape: one dropped draws afresh.
    const keys = (v: object) =>
      Object.entries(v)
        .filter(([, x]) => x !== undefined)
        .map(([k]) => k)
        .sort()
        .join("+");
    const series = (themed.series ?? []) as { type?: string }[];
    const shape = [
      scheme,
      hidden,
      reduced,
      keys(themed),
      ...series.map((s) => `${s.type}:${keys(s)}`),
    ].join();
    instance.setOption(themed, { notMerge: shape !== drawn.current, replaceMerge: ["series"] });
    drawn.current = shape;
    fit.current();
    instance.off("click");
    if (onSelect) {
      instance.on("click", (params: { data?: unknown }) => {
        const d = params.data as { key?: string } | undefined;
        if (d?.key != null) onSelect(d.key);
      });
    }
  }, [themed, onSelect, scheme, hidden, reduced]);

  return (
    <div
      ref={el}
      style={{ width: "100%", height }}
      role={label ? "img" : undefined}
      aria-label={label}
    />
  );
});
