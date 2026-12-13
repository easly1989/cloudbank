import { useElementSize } from "@mantine/hooks";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { categoryColor, useChartColors } from "../../../chartPalette";
import { toCivilDate } from "../../../civilDate";
import { formatMinor } from "../../../money";
import { dashboardSpendingQuery } from "../dashboardQueries";
import classes from "./AddedSections.module.css";
import type { SectionProps } from "./BaseDashboard";
import { Section, SectionEmpty } from "./Section";
import { squarify } from "./spendingMap";

const MONTHS = 12;
const HEIGHT = 220;
// A tile smaller than this keeps its words for a screen reader only.
const READABLE = { w: 64, h: 40 };
// The amount shows only where it fits: 12 px monospace is 0.6 em a character,
// plus the tile's padding and border.
const fits = (text: string, w: number) => text.length * 7.2 + 18 <= w;

/** Spending map (#902): the last twelve months' spending, a tile per category sized by its share. */
export function SpendingMapSection({ walletId }: SectionProps) {
  const { t } = useTranslation();
  const colors = useChartColors();
  const { ref, width } = useElementSize();
  const { from, to } = useMemo(() => {
    const now = new Date();
    return {
      from: toCivilDate(new Date(now.getFullYear(), now.getMonth() - (MONTHS - 1), 1)),
      to: toCivilDate(now),
    };
  }, []);
  const q = useQuery(dashboardSpendingQuery(walletId, from, to, "category"));
  const base = q.data?.baseCurrency ?? undefined;
  const slices = useMemo(
    () =>
      [...(q.data?.topCategories ?? [])]
        .filter((s) => s.amount > 0)
        .sort((a, b) => b.amount - a.amount),
    [q.data],
  );
  const tiles = useMemo(
    () =>
      squarify(
        slices.map((s) => s.amount),
        width,
        HEIGHT,
      ),
    [slices, width],
  );
  const head = {
    title: t("dashboard.base.spendingMap.title"),
    hint: t("dashboard.base.spendingMap.hint", { months: MONTHS }),
    testId: "base-spendingMap",
  };

  if (q.isPending) {
    return (
      <Section {...head}>
        <div className={classes.skeleton} style={{ height: HEIGHT }} />
      </Section>
    );
  }
  if (!base || slices.length === 0) {
    return (
      <Section {...head}>
        <SectionEmpty>{t("dashboard.base.spendingMap.empty")}</SectionEmpty>
      </Section>
    );
  }
  const total = slices.reduce((s, x) => s + x.amount, 0);
  return (
    <Section {...head}>
      <div ref={ref} className={classes.map} role="list" data-cb-sensitive>
        {width > 0 &&
          slices.map((s, i) => {
            const tile = tiles[i];
            const color = s.categoryId === 0 ? colors.other : categoryColor(colors, i);
            const readable = tile.w >= READABLE.w && tile.h >= READABLE.h;
            const amount = formatMinor(s.amount, base);
            return (
              <div
                key={`${s.categoryId}-${s.name}`}
                role="listitem"
                className={classes.tile}
                data-sliver={!readable || undefined}
                style={{
                  left: tile.x,
                  top: tile.y,
                  width: tile.w,
                  height: tile.h,
                  background: `color-mix(in srgb, ${color} 22%, var(--mantine-color-body))`,
                  boxShadow: `inset 3px 0 0 ${color}`,
                }}
              >
                <span className={readable ? classes.tileName : classes.quiet}>
                  {s.categoryId === 0 ? t("dashboard.other") : s.name}
                </span>
                <span
                  className={readable && fits(amount, tile.w) ? classes.tileAmount : classes.quiet}
                >
                  {amount}
                </span>
              </div>
            );
          })}
      </div>
      <div className={classes.legend}>
        <span data-cb-sensitive>
          {t("dashboard.base.spendingMap.total", { amount: formatMinor(total, base) })}
        </span>
      </div>
    </Section>
  );
}
