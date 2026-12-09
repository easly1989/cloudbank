import type { EChartsOption } from "echarts";

// The chart style picked on #815 (Vivace, docs/design): every ECharts chart
// gets the same entry, transitions, fill under its lines and tooltip, and none
// of the motion when the reader asks for less.

/** The #815 numbers. */
export const CHART_MOTION = {
  enter: 700,
  line: 900,
  easing: "cubicOut",
  update: 500,
  updateEasing: "cubicInOut",
  /** Between one bar and the next. */
  stagger: 45,
  /** The fill under a line, top to base, as the line colour's alpha. */
  fill: [0.3, 0.02],
  tooltip: 0.3,
} as const;

export interface ChartStyleContext {
  reduced: boolean;
  dark: boolean;
  lang: string;
  /** "{{change}} on {{label}}" and "same as {{label}}". */
  words: { change: (change: string, label: string) => string; same: (label: string) => string };
}

type Dict = Record<string, unknown>;
type Formatter = (v: unknown) => string;
const asDict = (v: unknown): Dict => (v && typeof v === "object" ? (v as Dict) : {});

const LOOK = {
  light: {
    surface: "#FFFFFF",
    border: "#CBD2DC",
    text: "#12161D",
    muted: "#67707E",
    accent: "#1C46AE",
    shadow: "rgba(16,24,40,0.12)",
  },
  dark: {
    surface: "#161C25",
    border: "#2E3847",
    text: "#E8EDF5",
    muted: "#A6B0BF",
    accent: "#7AA2FF",
    shadow: "rgba(0,0,0,0.45)",
  },
};

/** `#rrggbb` at an alpha, or null for any other colour. */
export function withAlpha(color: unknown, alpha: number): string | null {
  if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) return null;
  const n = parseInt(color.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

function fillUnder(color: unknown): Dict | null {
  const top = withAlpha(color, CHART_MOTION.fill[0]);
  const base = withAlpha(color, CHART_MOTION.fill[1]);
  if (!top || !base) return null;
  return {
    type: "linear",
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: 0, color: top },
      { offset: 1, color: base },
    ],
  };
}

const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

const valueOf = (d: unknown): number | null => {
  const v = d && typeof d === "object" && !Array.isArray(d) ? (d as Dict).value : d;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};

const firstLine = (s: unknown) => String(s ?? "").split("\n")[0];

/**
 * The tooltip of an axis chart: the bucket, then each figure with its change on
 * the bucket before. Bars compare by how much (a percentage of the size), lines
 * by the difference. A bucket still running (`partial` on its data item)
 * compares with nothing: its label already says so.
 */
function compareTooltip(option: Dict, ctx: ChartStyleContext, look: (typeof LOOK)["light"]) {
  const series = (Array.isArray(option.series) ? option.series : [option.series]).map(asDict);
  const xAxis = asDict(Array.isArray(option.xAxis) ? option.xAxis[0] : option.xAxis);
  const categories = Array.isArray(xAxis.data) ? xAxis.data : [];
  const top = asDict(option.tooltip).valueFormatter as Formatter | undefined;
  const pct = new Intl.NumberFormat(ctx.lang, {
    style: "percent",
    maximumFractionDigits: 1,
    signDisplay: "exceptZero",
  });

  return (raw: unknown) => {
    const params = (Array.isArray(raw) ? raw : [raw]).map(asDict);
    if (params.length === 0) return "";
    const head = escape(String(params[0].axisValueLabel ?? "").replace(/\n/g, ", "));
    const rows = params
      .map((p) => {
        const s = series[Number(p.seriesIndex)] ?? {};
        if (asDict(s.tooltip).show === false) return "";
        const data = Array.isArray(s.data) ? s.data : [];
        const i = Number(p.dataIndex);
        const now = valueOf(data[i]);
        if (now == null) return "";
        const fmt = (asDict(s.tooltip).valueFormatter as Formatter | undefined) ?? top ?? String;
        const before = i > 0 ? valueOf(data[i - 1]) : null;
        const prev = escape(firstLine(categories[i - 1]));
        let note = "";
        if (!asDict(data[i]).partial && before != null && prev) {
          if (now === before) note = ctx.words.same(prev);
          else if (s.type === "bar") {
            if (before !== 0)
              note = ctx.words.change(
                pct.format((Math.abs(now) - Math.abs(before)) / Math.abs(before)),
                prev,
              );
          } else {
            const diff = now - before;
            note = ctx.words.change(`${diff > 0 ? "+" : ""}${fmt(diff)}`, prev);
          }
        }
        return (
          `<div style="display:flex;justify-content:space-between;gap:16px;align-items:baseline;line-height:1.6">` +
          `<span>${String(p.marker ?? "")}${escape(String(p.seriesName ?? ""))}</span>` +
          `<span style="font-family:var(--mantine-font-family-monospace);font-variant-numeric:tabular-nums">${escape(fmt(now))}</span></div>` +
          (note
            ? `<div style="text-align:right;color:${look.muted};font-size:11px;line-height:1.4">${escape(note)}</div>`
            : "")
        );
      })
      .join("");
    return `<div style="font-weight:600;margin-bottom:4px">${head}</div>${rows}`;
  };
}

/** The #815 style over a chart's option. A chart's own setting wins where it has one. */
export function applyChartStyle(option: EChartsOption, ctx: ChartStyleContext): EChartsOption {
  const o = option as unknown as Dict;
  const look = ctx.dark ? LOOK.dark : LOOK.light;
  const motion: Dict = ctx.reduced
    ? { animation: false }
    : {
        animation: true,
        animationDuration: CHART_MOTION.enter,
        animationEasing: CHART_MOTION.easing,
        animationDurationUpdate: CHART_MOTION.update,
        animationEasingUpdate: CHART_MOTION.updateEasing,
      };

  let bars = 0;
  const series = (Array.isArray(o.series) ? o.series : o.series ? [o.series] : []).map((raw, i) => {
    const s: Dict = { id: `s${i}`, ...asDict(raw) };
    if (s.type === "line" && s.areaStyle) {
      const fill = fillUnder(asDict(s.lineStyle).color ?? asDict(s.itemStyle).color ?? s.color);
      if (fill) s.areaStyle = { ...asDict(s.areaStyle), color: fill, opacity: 1 };
    }
    if (ctx.reduced) return s;
    if (s.type === "bar" && s.animationDelay == null) {
      const shift = bars++ * (CHART_MOTION.stagger / 2);
      s.animationDelay = (idx: number) => idx * CHART_MOTION.stagger + shift;
    } else if (s.type === "line" && s.animationDuration == null) {
      s.animationDuration = CHART_MOTION.line;
    } else if (s.type === "scatter" && s.animationDelay == null) {
      s.animationDelay = CHART_MOTION.line;
    }
    return s;
  });

  const styled: Dict = { ...o, ...motion };
  if (series.length) styled.series = series;
  if (o.tooltip) {
    const tip = asDict(o.tooltip);
    const axis = tip.trigger === "axis";
    styled.tooltip = {
      backgroundColor: look.surface,
      borderColor: look.border,
      borderWidth: 1,
      padding: [8, 10],
      textStyle: { color: look.text, fontSize: 12 },
      extraCssText: `border-radius:6px;box-shadow:0 4px 14px ${look.shadow};`,
      confine: true,
      transitionDuration: ctx.reduced ? 0 : CHART_MOTION.tooltip,
      ...(axis
        ? {
            axisPointer: { type: "shadow", shadowStyle: { color: withAlpha(look.accent, 0.08) } },
            formatter: compareTooltip(o, ctx, look),
          }
        : {}),
      ...tip,
    };
  }
  return styled as unknown as EChartsOption;
}
