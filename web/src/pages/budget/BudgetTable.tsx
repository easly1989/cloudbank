import { ActionIcon, Button, Menu, SegmentedControl, Tooltip, UnstyledButton } from "@mantine/core";
import {
  IconChevronLeft,
  IconChevronRight,
  IconDots,
  IconPencil,
  IconPlus,
  IconReceipt,
  IconTrash,
} from "@tabler/icons-react";
import type { CSSProperties, MouseEvent } from "react";
import { useTranslation } from "react-i18next";

import {
  type BudgetLine,
  type BudgetView,
  isOver,
  leftOf,
  type Pace,
  paceVerdict,
  pathOf,
  type Period,
  type PeriodKind,
} from "./budgetList";
import { Kpi, KpiStrip } from "../../components/KpiStrip";
import { usePrivacy } from "../../privacy";
import reg from "../RegisterPhone.module.css";
import classes from "./budget.module.css";
import { PinMenuItem } from "../../components/dashboard/PinMenuItem";

export interface BudgetActions {
  /** Open the sheet on a category: its budget, or a new one. */
  onEdit: (l: BudgetLine) => void;
  onTransactions: (l: BudgetLine) => void;
  onRemove: (l: BudgetLine) => void;
}

/** Money as the page shows it: a magnitude, in the wallet's base currency. */
export type Money = (minor: number) => string;

const stop = (fn: () => void) => (e: MouseEvent) => {
  e.stopPropagation();
  fn();
};

/** "13 October": today in the tick's words. */
const dayMonth = (date: string, lang: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString(lang, {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });

/**
 * The bar: what has gone, what is coming lighter, amber past the plan. When
 * the spending runs past the plan the bar is scaled to it and a notch marks
 * where the plan ended; the tick is where today stands in the period. The big
 * bar names the tick under it; a line's tick says, on hover, touch or focus,
 * what it means for that line (#625). A line paid once a month at most, like
 * rent, has no tick: its pace says nothing.
 */
export function BudgetBar({
  line,
  pace,
  money,
  big = false,
  tone,
}: {
  line: Pick<BudgetLine, "plan" | "spent" | "coming" | "oncePerMonth"> & { income?: boolean };
  pace: Pace | null;
  money: Money;
  big?: boolean;
  /** A phone's card (#924): grey, or amber when near its limit. */
  tone?: "calm" | "near";
}) {
  const { t, i18n } = useTranslation();
  const { plan, spent, coming } = line;
  const scale = Math.max(plan, spent + coming, 1);
  const gone = Math.min(Math.max(spent, 0), scale);
  const sp = (gone / scale) * 100;
  const co = (Math.min(Math.max(coming, 0), scale - gone) / scale) * 100;
  const over = !line.income && plan > 0 && spent + coming > plan;
  const tick = pace != null && plan > 0 && !line.oncePerMonth ? (pace.at * plan) / scale : null;
  const date = pace ? dayMonth(pace.today, i18n.language) : "";
  const hidden = usePrivacy();
  let tickText = "";
  if (pace && tick != null && !big) {
    const v = paceVerdict({ plan, spent, income: !!line.income }, pace.at);
    // In privacy mode (#626) the tick still says what it is, but not how
    // this line stands against it: that sentence is all its figures.
    tickText = [
      t(`budget.pace.passed.${pace.kind}`, { date, pace: v.pacePct }),
      ...(hidden
        ? []
        : [
            v.kind === "past"
              ? t("budget.pace.past", { amount: money(v.past ?? 0) })
              : t(`budget.pace.${v.kind}`, { spent: v.spentPct }),
          ]),
    ].join(" ");
  }
  return (
    <span
      className={classes.bar}
      data-over={over || undefined}
      data-tone={over ? undefined : tone}
      data-size={big ? "big" : undefined}
    >
      <span className={classes.fill} style={{ width: `${sp}%` }} />
      {co > 0 && <span className={classes.coming} style={{ left: `${sp}%`, width: `${co}%` }} />}
      {plan > 0 && plan < scale && (
        <i className={classes.planEnd} style={{ left: `${(plan / scale) * 100}%` }} />
      )}
      {pace && tick != null && big && (
        <>
          <i className={classes.pace} style={{ left: `${tick * 100}%` }} />
          <span
            className={classes.paceLabel}
            style={{ left: `${tick * 100}%`, "--at": tick } as CSSProperties}
            data-testid="budget-pace-label"
          >
            {t(`budget.pace.label.${pace.kind}`, { date, pace: Math.round(pace.at * 100) })}
          </span>
        </>
      )}
      {pace && tick != null && !big && (
        <Tooltip
          label={tickText}
          multiline
          w={250}
          withArrow
          events={{ hover: true, focus: true, touch: true }}
        >
          <button
            type="button"
            className={classes.paceHit}
            style={{ left: `${tick * 100}%` }}
            aria-label={tickText}
            onClick={(e) => e.stopPropagation()}
          >
            <i className={classes.paceMark} />
          </button>
        </Tooltip>
      )}
    </span>
  );
}

/**
 * Month | Year, ‹ the period ›, and ⋯ with the export. On a phone (#924) the
 * band of the #824 mockup, edge to edge under the bar: 44px arrows, and the
 * export in the bottom bar's More.
 */
export function PeriodBar({
  period,
  name,
  onKind,
  onShift,
  onExport,
  phone = false,
}: {
  period: Period;
  name: string;
  onKind: (k: PeriodKind) => void;
  onShift: (delta: number) => void;
  onExport: () => void;
  phone?: boolean;
}) {
  const { t } = useTranslation();
  const kind = (
    <SegmentedControl
      size="sm"
      className={phone ? classes.phoneKind : undefined}
      value={period.kind}
      onChange={(v) => onKind(v as PeriodKind)}
      data={[
        { value: "month", label: t("budget.month") },
        { value: "year", label: t("budget.year") },
      ]}
      aria-label={t("budget.periodKind")}
    />
  );
  const arrow = (delta: number) => (
    <ActionIcon
      variant="subtle"
      color="gray"
      size={phone ? 44 : 30}
      aria-label={t(delta < 0 ? "budget.previous" : "budget.next")}
      onClick={() => onShift(delta)}
    >
      {delta < 0 ? (
        <IconChevronLeft size={phone ? 20 : 16} />
      ) : (
        <IconChevronRight size={phone ? 20 : 16} />
      )}
    </ActionIcon>
  );
  if (phone)
    return (
      <div className={`${reg.bleed} ${reg.period}`} data-tour="budget-period">
        {kind}
        {arrow(-1)}
        <span className={reg.periodName} data-testid="budget-period-name" aria-live="polite">
          {name}
        </span>
        {arrow(1)}
      </div>
    );
  return (
    <div className={classes.period} data-tour="budget-period">
      {kind}
      <div className={classes.nav}>
        {arrow(-1)}
        <span className={classes.navName} data-testid="budget-period-name">
          {name}
        </span>
        {arrow(1)}
      </div>
      <Menu position="bottom-end" withinPortal>
        <Menu.Target>
          <ActionIcon variant="default" size={36} aria-label={t("budget.more")}>
            <IconDots size={16} />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item onClick={onExport}>{t("budget.exportCsv")}</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </div>
  );
}

/** Spent, left and how many are over, then the one bar over the whole budget. */
export function Figures({
  view,
  pace,
  days,
  money,
  phone = false,
}: {
  view: BudgetView;
  pace: Pace | null;
  days: number | null;
  money: Money;
  phone?: boolean;
}) {
  const { t } = useTranslation();
  const { total, over } = view;
  const left = leftOf(total);
  return (
    <>
      <KpiStrip tour="budget-figures" phoneLead={phone}>
        <Kpi
          label={t("budget.spent")}
          value={money(total.spent)}
          testId="budget-spent"
          sub={
            <>
              {t("budget.ofPlanned", { amount: money(total.plan) })}
              {total.coming > 0 && ` · ${t("budget.stillToCome", { amount: money(total.coming) })}`}
            </>
          }
          subSensitive
        />
        <Kpi
          label={left >= 0 ? t("budget.left") : t("budget.overLabel")}
          value={money(Math.abs(left))}
          color={left < 0 ? "var(--cb-attention)" : undefined}
          testId="budget-left"
          sub={
            days == null
              ? undefined
              : days === 0
                ? t("budget.lastDay")
                : t("budget.daysToGo", { count: days })
          }
        />
        {/* A phone keeps Spent and Left (#824); the count comes in only when
            a line is over (#924). */}
        {(!phone || over > 0) && (
          <Kpi
            label={t("budget.overCell")}
            value={over}
            color={over > 0 ? "var(--cb-attention)" : "var(--mantine-color-dimmed)"}
            testId="budget-over"
            sensitive={false}
            sub={t("budget.overOf", { count: view.spending.length })}
          />
        )}
      </KpiStrip>
      <div className={classes.totalBar} data-pace={pace ? "" : undefined}>
        <BudgetBar line={total} pace={pace} money={money} big />
      </div>
    </>
  );
}

function Name({ l, sub }: { l: BudgetLine; sub?: string }) {
  return (
    <span className={classes.name}>
      <span className={classes.nameText}>
        {l.parent && <span className={classes.parent}>{l.parent} › </span>}
        {l.name}
      </span>
      {sub && <span className={classes.nameSub}>{sub}</span>}
    </span>
  );
}

/** Left of the plan, or past it in amber; income reads as still to come. */
function LeftCell({ l, money }: { l: BudgetLine; money: Money }) {
  const { t } = useTranslation();
  const left = leftOf(l);
  if (l.income)
    return (
      <span className={`${classes.mono} ${classes.dim}`}>
        {left > 0
          ? t("budget.toGo", { amount: money(left) })
          : left === 0
            ? t("budget.allIn")
            : t("budget.above", { amount: money(-left) })}
      </span>
    );
  return left >= 0 ? (
    <span className={classes.mono}>{money(left)}</span>
  ) : (
    <span className={`${classes.mono} ${classes.amber}`}>
      {t("budget.over", { amount: money(-left) })}
    </span>
  );
}

function Spent({ l, money, dim = false }: { l: BudgetLine; money: Money; dim?: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      <span className={`${classes.mono} ${dim ? classes.dim : ""}`}>{money(l.spent)}</span>
      {l.coming > 0 && (
        <span data-cb-sensitive className={classes.sub}>
          {t("budget.toCome", { amount: money(l.coming) })}
        </span>
      )}
    </>
  );
}

function LineMenu({
  l,
  actions,
  size = 30,
}: {
  l: BudgetLine;
  actions: BudgetActions;
  size?: number;
}) {
  const { t } = useTranslation();
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <ActionIcon
          variant="subtle"
          color="gray"
          size={size}
          aria-label={t("budget.actionsFor", { name: l.name })}
          onClick={(e) => e.stopPropagation()}
        >
          <IconDots size={16} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown onClick={(e) => e.stopPropagation()}>
        <Menu.Item leftSection={<IconPencil size={16} />} onClick={() => actions.onEdit(l)}>
          {t("budget.menu.edit")}
        </Menu.Item>
        <Menu.Item
          leftSection={<IconReceipt size={16} />}
          onClick={() => actions.onTransactions(l)}
        >
          {t("budget.menu.transactions")}
        </Menu.Item>
        <PinMenuItem target={{ kind: "budget", id: l.id }} />
        <Menu.Divider />
        <Menu.Item
          color="red"
          leftSection={<IconTrash size={16} />}
          onClick={() => actions.onRemove(l)}
        >
          {t("budget.menu.remove")}
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

/**
 * Every budget line in the register's card (#568): the budgeted spending,
 * largest plan first, then the spending with no budget (not over anything),
 * then the income expected, when there is any.
 */
export function BudgetTable({
  view,
  pace,
  money,
  monthly,
  actions,
}: {
  view: BudgetView;
  pace: Pace | null;
  money: Money;
  /** The categories whose plan changes month by month. */
  monthly: Set<number>;
  actions: BudgetActions;
}) {
  const { t } = useTranslation();
  const { spending, loose, income, total, looseTotal, incomeTotal } = view;
  const left = leftOf(total);
  const row = (l: BudgetLine) => (
    <div
      key={l.id}
      className={classes.tr}
      data-row
      data-testid={`budget-row-${l.id}`}
      data-over={isOver(l) || undefined}
      onClick={() => actions.onEdit(l)}
    >
      <Name l={l} sub={monthly.has(l.id) ? t("budget.monthByMonth") : undefined} />
      <span className={`${classes.r} ${classes.mono} ${classes.dim}`}>{money(l.plan)}</span>
      <span className={classes.r}>
        <Spent l={l} money={money} />
      </span>
      <span className={classes.r}>
        <LeftCell l={l} money={money} />
      </span>
      <span>
        <BudgetBar line={l} pace={pace} money={money} />
      </span>
      <span>
        <LineMenu l={l} actions={actions} />
      </span>
    </div>
  );
  return (
    <div className={classes.card} data-testid="budget-table" data-tour="budget-table">
      <div className={`${classes.tr} ${classes.head}`} role="presentation">
        <span>{t("budget.col.category")}</span>
        <span className={classes.r}>{t("budget.col.planned")}</span>
        <span className={classes.r}>{t("budget.col.spent")}</span>
        <span className={classes.r}>{t("budget.col.left")}</span>
        <span />
        <span />
      </div>
      {spending.length > 0 && (
        <>
          <div className={`${classes.tr} ${classes.group}`}>
            <span>{t("budget.inBudget")}</span>
            <span className={`${classes.r} ${classes.mono}`}>{money(total.plan)}</span>
            <span className={`${classes.r} ${classes.mono}`}>{money(total.spent)}</span>
            <span className={`${classes.r} ${classes.mono}`}>
              {left >= 0 ? money(left) : t("budget.over", { amount: money(-left) })}
            </span>
            <span />
            <span />
          </div>
          {spending.map(row)}
        </>
      )}
      {loose.length > 0 && (
        <>
          <div className={`${classes.tr} ${classes.group}`}>
            <span>{t("budget.notInBudget")}</span>
            <span />
            <span className={`${classes.r} ${classes.mono}`}>{money(looseTotal)}</span>
            <span />
            <span />
            <span />
          </div>
          {loose.map((l) => (
            <div
              key={l.id}
              className={`${classes.tr} ${classes.loose}`}
              data-row
              data-testid={`budget-loose-${l.id}`}
              onClick={() => actions.onEdit(l)}
            >
              <Name l={l} />
              <span className={`${classes.r} ${classes.dim}`}>—</span>
              <span className={classes.r}>
                <Spent l={l} money={money} dim />
              </span>
              <span />
              <span>
                <Button
                  size="compact-sm"
                  variant="default"
                  className={classes.addLine}
                  leftSection={<IconPlus size={14} />}
                  onClick={stop(() => actions.onEdit(l))}
                >
                  {t("budget.add")}
                </Button>
              </span>
              <span />
            </div>
          ))}
        </>
      )}
      {income.length > 0 && (
        <>
          <div className={`${classes.tr} ${classes.group}`}>
            <span>{t("budget.expectedIncome")}</span>
            <span className={`${classes.r} ${classes.mono}`}>{money(incomeTotal.plan)}</span>
            <span className={`${classes.r} ${classes.mono}`}>{money(incomeTotal.spent)}</span>
            <span />
            <span />
            <span />
          </div>
          {income.map(row)}
        </>
      )}
    </div>
  );
}

/**
 * The phone (#924, Budget A of #824): a band per group, edge to edge, and a
 * two-line card per line: the name and what is left (or over) on the first,
 * spent of planned and the share on the second, the bar under them. The
 * budgeted spending, then the income expected, then the spending with no
 * budget, one line each.
 */
export function BudgetPhoneList({
  view,
  pace,
  money,
  actions,
}: {
  view: BudgetView;
  pace: Pace | null;
  money: Money;
  actions: BudgetActions;
}) {
  const { t } = useTranslation();
  const right = (l: BudgetLine) => {
    const left = leftOf(l);
    if (l.income)
      return left > 0
        ? t("budget.toGo", { amount: money(left) })
        : left === 0
          ? t("budget.allIn")
          : t("budget.above", { amount: money(-left) });
    return left >= 0 ? (
      t("budget.remaining", { amount: money(left) })
    ) : (
      <span className={classes.amber}>{t("budget.over", { amount: money(-left) })}</span>
    );
  };
  const spentOf = (spent: number, plan: number) =>
    t("budget.spentOf", { spent: money(spent), budget: money(plan) });
  // The accent only where a line needs looking at (#924): past its plan, or
  // near it, ahead of the period's pace (#625's tick).
  const near = (l: BudgetLine) =>
    pace != null && !l.income && paceVerdict(l, pace.at).kind === "ahead";
  // A row opens its plan wherever it is tapped. Its name is the button, not the
  // whole row: the bar's tick is a button of its own (#625), and a button
  // cannot sit inside another.
  const row = (l: BudgetLine) => (
    <div
      key={l.id}
      className={`${reg.row} ${classes.prow}`}
      data-testid={`budget-row-${l.id}`}
      onClick={() => actions.onEdit(l)}
    >
      <span className={reg.rowBody}>
        <UnstyledButton className={classes.prowTop} onClick={stop(() => actions.onEdit(l))}>
          <span className={reg.l1}>
            <span className={reg.payee}>
              <span data-truncate-ok>
                {l.name}
                {l.parent && <span className={classes.prowParent}> {l.parent}</span>}
              </span>
            </span>
            <span
              className={`${classes.prowLeft} ${near(l) ? classes.amber : ""}`}
              data-cb-sensitive
            >
              {right(l)}
            </span>
          </span>
          <span className={reg.l2}>
            <span className={reg.x} data-cb-sensitive>
              {spentOf(l.spent, l.plan)}
              {l.coming > 0 && ` · ${t("budget.toCome", { amount: money(l.coming) })}`}
            </span>
            {l.plan > 0 && (
              <span className={reg.aside} data-cb-sensitive>
                {Math.round((l.spent / l.plan) * 100)}%
              </span>
            )}
          </span>
        </UnstyledButton>
        <BudgetBar line={l} pace={pace} money={money} tone={near(l) ? "near" : "calm"} />
      </span>
    </div>
  );
  return (
    <div className={reg.rows}>
      {view.spending.length > 0 && (
        <div data-testid="budget-table" data-tour="budget-table">
          <div className={reg.band}>
            <span>{t("budget.inBudget")}</span>
            <span data-cb-sensitive>{spentOf(view.total.spent, view.total.plan)}</span>
          </div>
          {view.spending.map(row)}
        </div>
      )}
      {view.income.length > 0 && (
        <>
          <div className={reg.band}>
            <span>{t("budget.expectedIncome")}</span>
            <span data-cb-sensitive>{spentOf(view.incomeTotal.spent, view.incomeTotal.plan)}</span>
          </div>
          {view.income.map(row)}
        </>
      )}
      {view.loose.length > 0 && (
        <>
          <div className={reg.band}>
            <span>{t("budget.notInBudget")}</span>
            <span className={classes.mono}>{money(view.looseTotal)}</span>
          </div>
          {view.loose.map((l) => (
            <UnstyledButton
              key={l.id}
              className={`${reg.row} ${classes.prowLoose}`}
              data-testid={`budget-loose-${l.id}`}
              onClick={() => actions.onEdit(l)}
            >
              <span className={reg.rowBody}>
                <span className={reg.l1}>
                  <span className={`${reg.payee} ${classes.looseName}`}>
                    <span data-truncate-ok>{pathOf(l)}</span>
                  </span>
                  <span className={reg.amount} data-cb-sensitive>
                    {money(l.spent + l.coming)}
                  </span>
                </span>
              </span>
            </UnstyledButton>
          ))}
        </>
      )}
    </div>
  );
}

/** Empty is an invitation: what a budget does, where the money went, the button. */
export function BudgetEmpty({
  suggestions,
  money,
  onAdd,
}: {
  suggestions: { line: BudgetLine; monthly: number }[];
  money: Money;
  onAdd: (l?: BudgetLine, amount?: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={classes.empty} data-testid="budget-empty">
      <h3 className={classes.emptyTitle}>{t("budget.emptyTitle")}</h3>
      <p className={classes.emptyBody}>
        {suggestions.length ? t("budget.emptyBody") : t("budget.emptyBodyNone")}
      </p>
      {suggestions.length > 0 && (
        <div className={classes.suggestions}>
          {suggestions.map(({ line, monthly }) => (
            <div key={line.id} className={classes.suggestion}>
              <span>{pathOf(line)}</span>
              <span className={`${classes.mono} ${classes.dim}`}>
                {t("budget.aMonth", { amount: money(monthly) })}
              </span>
              <Button
                size="compact-sm"
                variant="default"
                className={classes.addLine}
                leftSection={<IconPlus size={14} />}
                onClick={() => onAdd(line, monthly)}
              >
                {t("budget.addOne")}
              </Button>
            </div>
          ))}
        </div>
      )}
      <Button onClick={() => onAdd()}>{t("budget.add")}</Button>
    </div>
  );
}
