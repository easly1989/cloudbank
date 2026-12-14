import { ActionIcon, Button, Menu, UnstyledButton } from "@mantine/core";
import {
  IconBuildingBank,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconDots,
  IconPlus,
} from "@tabler/icons-react";
import type { MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Kpi, KpiStrip } from "../../components/KpiStrip";
import type { GoalLine, GoalsView } from "./goalList";
import { type GoalActions, type Money, useGoalWords } from "./goalWords";
import reg from "../RegisterPhone.module.css";
import classes from "./goals.module.css";
import { PinMenuItem } from "../../components/dashboard/PinMenuItem";

const stop = (fn: () => void) => (e: MouseEvent) => {
  e.stopPropagation();
  fn();
};

/** What is in, green once reached, grey once closed. */
export function GoalBar({
  l,
  money,
  small = false,
}: {
  l: GoalLine;
  money: Money;
  small?: boolean;
}) {
  const { t } = useTranslation();
  const w = l.targetAmount > 0 ? Math.min(100, (Math.max(l.saved, 0) / l.targetAmount) * 100) : 0;
  return (
    <span
      className={classes.bar}
      data-size={small ? "small" : undefined}
      data-state={l.closed ? "closed" : l.reached ? "reached" : undefined}
      // The small bar sits in a phone row that is itself a button and already
      // says the saved figure and the target in words, so it only draws.
      {...(small
        ? { "aria-hidden": true }
        : {
            role: "progressbar",
            "aria-label": l.name,
            "aria-valuemin": 0,
            "aria-valuemax": 100,
            "aria-valuenow": Math.round(w),
            "aria-valuetext": t("goals.barValue", {
              saved: money(l.saved),
              target: money(l.targetAmount),
            }),
          })}
    >
      <span style={{ width: `${w}%` }} />
    </span>
  );
}

/**
 * Saved, the month's share against the pace, and what is left free. A phone
 * (#924, Goals of #824) leads with what is still to go instead, the saved
 * figure under it.
 */
export function Figures({
  view,
  wallet,
  money,
  phone = false,
}: {
  view: GoalsView;
  /** Today's balance of the whole wallet, in the base currency. */
  wallet: number | null;
  money: Money;
  phone?: boolean;
}) {
  const { t } = useTranslation();
  const dated = view.open.some((l) => l.need != null);
  return (
    <KpiStrip tour="goals-figures" phoneLead={phone}>
      {phone ? (
        <Kpi
          label={t("goals.leftLabel")}
          value={money(view.left)}
          testId="goals-left"
          sub={t("goals.leftSub", {
            saved: money(view.saved),
            target: money(view.target),
            count: view.count,
          })}
          subSensitive
        />
      ) : (
        <Kpi
          label={t("goals.saved")}
          value={money(view.saved)}
          testId="goals-saved"
          sub={t("goals.savedOf", { target: money(view.target), count: view.count })}
          subSensitive
        />
      )}
      <Kpi
        label={t(phone ? "goals.monthlyShort" : "goals.monthly")}
        value={money(view.need)}
        testId="goals-monthly"
        subSensitive={dated}
        sub={
          dated ? (
            <>
              {/* A phone's half cell keeps to the pace (#924). */}
              {!phone && `${t("goals.monthlySub")} · `}
              <span className={view.pace < view.need ? classes.amber : undefined}>
                {t("goals.lately", { amount: money(view.pace) })}
              </span>
            </>
          ) : (
            t("goals.monthlyNone")
          )
        }
      />
      {/* The cell waits for the balance with a dash, so the strip keeps its
          three cells and does not move under the reader. */}
      <Kpi
        label={t("goals.free")}
        value={wallet == null ? "—" : money(wallet - view.saved)}
        testId="goals-free"
        sub={wallet == null ? undefined : t("goals.freeSub", { wallet: money(wallet) })}
        subSensitive
      />
    </KpiStrip>
  );
}

export function GoalMenu({
  l,
  actions,
  size = 30,
}: {
  l: GoalLine;
  actions: GoalActions;
  size?: number;
}) {
  const { t } = useTranslation();
  const takeOut = (
    <Menu.Item disabled={l.saved <= 0} onClick={() => actions.onTakeOut(l)}>
      {t("goals.menu.takeOut")}
    </Menu.Item>
  );
  const remove = (
    <Menu.Item color="red" onClick={() => actions.onDelete(l)}>
      {t("goals.menu.delete")}
    </Menu.Item>
  );
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <ActionIcon
          variant="subtle"
          color="gray"
          size={size}
          aria-label={t("goals.actionsFor", { name: l.name })}
          onClick={(e) => e.stopPropagation()}
        >
          <IconDots size={16} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown onClick={(e) => e.stopPropagation()}>
        {l.closed ? (
          <>
            <Menu.Item onClick={() => actions.onReopen(l)}>{t("goals.menu.reopen")}</Menu.Item>
            <PinMenuItem target={{ kind: "goal", id: l.id }} />
            <Menu.Divider />
            {remove}
          </>
        ) : l.reached ? (
          <>
            <Menu.Item onClick={() => actions.onClose(l)}>{t("goals.menu.close")}</Menu.Item>
            {takeOut}
            <Menu.Item onClick={() => actions.onOpen(l)}>{t("goals.menu.edit")}</Menu.Item>
            <PinMenuItem target={{ kind: "goal", id: l.id }} />
            <Menu.Divider />
            {remove}
          </>
        ) : (
          <>
            <Menu.Item onClick={() => actions.onPutIn(l)}>{t("goals.menu.putIn")}</Menu.Item>
            {takeOut}
            <Menu.Item onClick={() => actions.onOpen(l)}>{t("goals.menu.edit")}</Menu.Item>
            <PinMenuItem target={{ kind: "goal", id: l.id }} />
            <Menu.Divider />
            <Menu.Item onClick={() => actions.onGiveUp(l)}>{t("goals.menu.giveUp")}</Menu.Item>
            {remove}
          </>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}

/** Put in on an open goal, Close on a reached one, nothing once closed. */
function RowButton({ l, actions }: { l: GoalLine; actions: GoalActions }) {
  const { t } = useTranslation();
  if (l.closed) return null;
  return l.reached ? (
    <Button
      size="compact-sm"
      variant="default"
      className={classes.rowButton}
      data-close
      leftSection={<IconCheck size={14} />}
      onClick={stop(() => actions.onClose(l))}
    >
      {t("goals.close")}
    </Button>
  ) : (
    <Button
      size="compact-sm"
      variant="default"
      className={classes.rowButton}
      leftSection={<IconPlus size={14} />}
      onClick={stop(() => actions.onPutIn(l))}
    >
      {t("goals.putIn")}
    </Button>
  );
}

/** The fold over the history: a band that opens and closes it. */
function HistoryFold({
  count,
  open,
  onToggle,
  className,
}: {
  count: number;
  open: boolean;
  onToggle: () => void;
  className: string;
}) {
  const { t } = useTranslation();
  return (
    <UnstyledButton
      className={`${className} ${classes.foldRow}`}
      aria-expanded={open}
      onClick={onToggle}
      data-testid="goals-history-fold"
    >
      <span className={classes.fold}>
        {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
        {t("goals.history")}
        <span className={classes.foldCount}>{t("goals.historyCount", { count })}</span>
      </span>
    </UnstyledButton>
  );
}

export interface GoalListProps {
  view: GoalsView;
  money: Money;
  today: string;
  /** The account names, for the goals kept in one. */
  accountName: (id: number) => string | undefined;
  historyOpen: boolean;
  onToggleHistory: () => void;
  actions: GoalActions;
}

/**
 * Every goal in the register's card (#572): those under way, soonest date
 * first; those reached and waiting to be closed; and the history, folded.
 */
export function GoalsTable({
  view,
  money,
  today,
  accountName,
  historyOpen,
  onToggleHistory,
  actions,
}: GoalListProps) {
  const { t } = useTranslation();
  const { when, status } = useGoalWords(today, money);
  const row = (l: GoalLine) => {
    const s = status(l);
    const account = !l.closed && l.accountId != null ? accountName(l.accountId) : undefined;
    return (
      <div
        key={l.id}
        className={`${classes.tr} ${l.closed ? classes.closed : ""}`}
        data-row
        data-testid={`goal-row-${l.id}`}
        onClick={() => actions.onOpen(l)}
      >
        <span className={classes.name}>
          <span className={classes.nameText}>{l.name}</span>
          <span className={classes.sub}>
            {when(l)}
            {account && (
              <>
                {" · "}
                <span className={classes.acc}>
                  <IconBuildingBank size={12} /> {account}
                </span>
              </>
            )}
          </span>
        </span>
        <span className={`${classes.r} ${classes.mono}`}>{money(l.saved)}</span>
        <span className={`${classes.r} ${classes.mono} ${classes.dim}`}>
          {money(l.targetAmount)}
        </span>
        <span>
          <GoalBar l={l} money={money} />
        </span>
        <span className={classes.status}>
          {/* What is still needed, and at what pace, are figures; "reached"
              and a month are not (#626). */}
          <span data-cb-sensitive={(!l.reached && (l.pastDate || l.need != null)) || undefined}>
            {s.main}
          </span>
          {s.sub && (
            <span data-cb-sensitive={!l.reached || undefined} className={classes.sub}>
              {s.sub}
            </span>
          )}
        </span>
        <span>
          <RowButton l={l} actions={actions} />
        </span>
        <span>
          <GoalMenu l={l} actions={actions} />
        </span>
      </div>
    );
  };
  const band = (label: ReactNode) => (
    <div className={`${classes.tr} ${classes.group}`}>
      <span>{label}</span>
    </div>
  );
  return (
    <div className={classes.card} data-testid="goals-table" data-tour="goals-table">
      <div className={`${classes.tr} ${classes.head}`} role="presentation">
        <span>{t("goals.col.goal")}</span>
        <span className={classes.r}>{t("goals.col.saved")}</span>
        <span className={classes.r}>{t("goals.col.target")}</span>
        <span />
        <span>{t("goals.col.gettingThere")}</span>
        <span />
        <span />
      </div>
      {view.open.map(row)}
      {view.reached.length > 0 && (
        <>
          {band(t("goals.groupReached"))}
          {view.reached.map(row)}
        </>
      )}
      {view.history.length > 0 && (
        <>
          <HistoryFold
            count={view.history.length}
            open={historyOpen}
            onToggle={onToggleHistory}
            className={`${classes.tr} ${classes.group}`}
          />
          {historyOpen && view.history.map(row)}
        </>
      )}
    </div>
  );
}

/**
 * The phone (#924, Goals of #824): a card per goal, edge to edge. The name and
 * what is saved, when it is for and the target, the bar, then how it is
 * getting there with Put in (or Close, once reached) at hand. The bands are
 * the reached goals and the history, folded.
 */
export function GoalsPhoneList({
  view,
  money,
  today,
  historyOpen,
  onToggleHistory,
  actions,
}: GoalListProps) {
  const { t } = useTranslation();
  const { when, status } = useGoalWords(today, money);
  // The card opens its goal wherever it is tapped; its name is the button, as
  // Put in is a button of its own.
  const row = (l: GoalLine) => {
    const s = status(l);
    return (
      <div
        key={l.id}
        className={`${reg.row} ${classes.pcard} ${l.closed ? classes.closed : ""}`}
        data-testid={`goal-row-${l.id}`}
        onClick={() => actions.onOpen(l)}
      >
        <span className={reg.rowBody}>
          <UnstyledButton className={classes.pcardTop} onClick={stop(() => actions.onOpen(l))}>
            <span className={reg.l1}>
              <span className={reg.payee}>
                <span className={l.closed ? classes.dim : undefined} data-truncate-ok>
                  {l.name}
                </span>
              </span>
              <span className={`${reg.amount} ${classes.mono}`}>{money(l.saved)}</span>
            </span>
            <span className={reg.l2}>
              <span className={reg.x} data-truncate-ok>
                {when(l)}
              </span>
              <span className={reg.aside} data-cb-sensitive>
                {t("goals.ofTarget", { amount: money(l.targetAmount) })}
              </span>
            </span>
          </UnstyledButton>
          <GoalBar l={l} money={money} />
          <span className={classes.pcardFoot}>
            <span
              className={classes.pcardStatus}
              data-cb-sensitive={(!l.reached && (l.pastDate || l.need != null)) || undefined}
            >
              {/* The month's share only; the pace and the month it gets there
                  are in the goal's sheet (#924). */}
              {s.main}
            </span>
            <RowButton l={l} actions={actions} />
          </span>
        </span>
      </div>
    );
  };
  return (
    <div className={reg.rows} data-testid="goals-table" data-tour="goals-table">
      {view.open.map(row)}
      {view.reached.length > 0 && (
        <>
          <div className={reg.band}>{t("goals.groupReached")}</div>
          {view.reached.map(row)}
        </>
      )}
      {view.history.length > 0 && (
        <>
          <HistoryFold
            count={view.history.length}
            open={historyOpen}
            onToggle={onToggleHistory}
            className={`${reg.band} ${classes.pfold}`}
          />
          {historyOpen && view.history.map(row)}
        </>
      )}
    </div>
  );
}

export interface GoalExample {
  key: "trip" | "fund" | "bike";
  sub: string;
  onUse: () => void;
}

/** Empty is an invitation: what a goal is, three to start from, the button. */
export function GoalsEmpty({ examples, onAdd }: { examples: GoalExample[]; onAdd: () => void }) {
  const { t } = useTranslation();
  return (
    <div className={classes.empty} data-testid="goals-empty">
      <h3 className={classes.emptyTitle}>{t("goals.empty.title")}</h3>
      <p className={classes.emptyBody}>{t("goals.empty.body")}</p>
      <div className={classes.examples}>
        {examples.map((e) => (
          <div key={e.key} className={classes.example}>
            <span>
              {t(`goals.empty.${e.key}`)}
              <span className={classes.exampleSub}>{e.sub}</span>
            </span>
            <Button
              size="compact-sm"
              variant="default"
              className={classes.rowButton}
              leftSection={<IconPlus size={14} />}
              onClick={e.onUse}
            >
              {t("goals.empty.use")}
            </Button>
          </div>
        ))}
      </div>
      <Button onClick={onAdd} data-tour="goals-add">
        {t("goals.add")}
      </Button>
    </div>
  );
}
