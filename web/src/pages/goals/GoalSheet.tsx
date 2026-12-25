import { ActionIcon, Button, Menu, Select, Text, TextInput } from "@mantine/core";
import {
  IconDots,
  IconMinus,
  IconPencil,
  IconPlus,
  IconRepeat,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  type Account,
  createGoal,
  deleteGoalContribution,
  deleteGoalRepeat,
  type GoalRepeat,
  listGoalContributions,
  listGoalRepeats,
  updateGoal,
} from "../../api/client";
import { useConfirm } from "../../components/confirmContext";
import { SideSheet } from "../../components/SideSheet";
import { ENTRY_SHEET } from "../../components/entrySheetTheme";
import { type MoneyFormat, minorToInput } from "../../money";
import { useAmountParser } from "../../useAmountParser";
import { useDayMonth } from "../categories/labels";
import { type GoalLine, monthIndex } from "./goalList";
import { type GoalActions, type Money, useGoalWords, useMonthName } from "./goalWords";
import classes from "./goals.module.css";
import { notifyError } from "../../notifyError";
import { WrapText } from "../../components/WrapText";
import { useDateFormat } from "../../dates";
import { PinMenuItem } from "../../components/dashboard/PinMenuItem";

/**
 * A new goal's starting values, from one of the empty page's examples; on a
 * goal, the date an AI proposal moves it to (#699).
 */
export interface GoalPreset {
  name: string;
  targetAmount?: number;
  targetDate?: string;
}

const showError = (err: unknown) => notifyError(err);

/**
 * A goal in the sheet beside the page (#572): its name, target and date, the
 * account it is kept in (for reference), a note, and the money put in and
 * taken out, each movement deletable after a confirmation. A closed goal's
 * money stays as it is until the goal is reopened.
 */
export function GoalSheet({
  opened,
  onClose,
  walletId,
  goal,
  preset,
  accounts,
  fmt,
  money,
  today,
  onSaved,
  actions,
  onEditRepeat,
  covered,
}: {
  opened: boolean;
  onClose: () => void;
  walletId: number;
  /** The goal to edit; null for a new one. */
  goal: GoalLine | null;
  preset: GoalPreset | null;
  accounts: Account[];
  fmt: MoneyFormat;
  money: Money;
  today: string;
  onSaved: () => void;
  actions: GoalActions;
  onEditRepeat: (goal: GoalLine, repeat: GoalRepeat) => void;
  /** The money sheet is open over this one. */
  covered: boolean;
}) {
  const { t } = useTranslation();
  const cellDate = useDateFormat();
  const confirm = useConfirm();
  const parseAmount = useAmountParser();
  const day = useDayMonth(today);
  const month = useMonthName();
  const { status } = useGoalWords(today, money);

  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [accountId, setAccountId] = useState<string | null>(null);
  const [note, setNote] = useState("");

  // Seeded on opening, during render, so the sheet never shows a frame of the
  // goal before; the key is null while closed, so reopening starts afresh.
  const openKey = opened ? `${goal?.id ?? "new"}:${preset?.name ?? ""}` : null;
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  if (openKey !== openedFor) {
    setOpenedFor(openKey);
    if (openKey !== null) {
      const amount = goal?.targetAmount ?? preset?.targetAmount;
      setName(goal?.name ?? preset?.name ?? "");
      setTarget(amount ? minorToInput(amount, fmt.fracDigits, fmt.decimalChar) : "");
      setTargetDate(preset?.targetDate ?? goal?.targetDate ?? "");
      setAccountId(goal?.accountId != null ? String(goal.accountId) : null);
      setNote(goal?.note ?? "");
    }
  }

  const targetMinor = parseAmount(target, fmt.fracDigits, fmt.decimalChar) ?? 0;

  const moves = useQuery({
    queryKey: ["goalContributions", walletId, goal?.id],
    queryFn: () => listGoalContributions(walletId, goal!.id),
    enabled: opened && goal != null,
  });

  // A closed goal's repeats wait for it to be reopened.
  const repeats = useQuery({
    queryKey: ["goalRepeats", walletId, goal?.id],
    queryFn: () => listGoalRepeats(walletId, goal!.id),
    enabled: opened && goal != null && !goal.closed,
  });
  const removeRepeat = useMutation({
    mutationFn: (id: number) => deleteGoalRepeat(walletId, goal!.id, id),
    onSuccess: onSaved,
    onError: showError,
  });
  const repeatTitle = (r: GoalRepeat) =>
    t(r.amount > 0 ? "goals.repeat.titleIn" : "goals.repeat.titleOut", {
      amount: money(Math.abs(r.amount)),
      cadence: t(`goals.repeat.cadence.${r.unit}`, { count: r.everyN }),
    });
  const repeatSub = (r: GoalRepeat) =>
    r.untilReached
      ? t("goals.repeat.nextReached", { date: day(r.nextDate) })
      : r.endDate
        ? t("goals.repeat.nextUntil", { date: day(r.nextDate), end: day(r.endDate) })
        : t("goals.repeat.nextAlways", { date: day(r.nextDate) });

  const askRemoveRepeat = async (r: GoalRepeat) => {
    const ok = await confirm({
      title: t("goals.repeat.confirmDeleteTitle"),
      body: t(
        r.amount > 0 ? "goals.repeat.confirmDeleteBodyIn" : "goals.repeat.confirmDeleteBodyOut",
        { name: [repeatTitle(r), r.note].filter(Boolean).join(" · ") },
      ),
      confirmLabel: t("goals.confirmDeleteMove"),
      danger: true,
    });
    if (ok) removeRepeat.mutate(r.id);
  };

  // Tells one repeat's Edit and Delete from another's, two alike included.
  const repeatName = (r: GoalRepeat, i: number) =>
    [(repeats.data?.length ?? 0) > 1 ? `${i + 1}` : "", repeatTitle(r), repeatSub(r), r.note]
      .filter(Boolean)
      .join(", ");

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(),
        targetAmount: targetMinor,
        targetDate: targetDate || null,
        accountId: accountId ? Number(accountId) : null,
        note,
      };
      return goal ? updateGoal(walletId, goal.id, body) : createGoal(walletId, body);
    },
    onSuccess: () => {
      onSaved();
      onClose();
    },
    onError: showError,
  });

  const removeMove = useMutation({
    mutationFn: (id: number) => deleteGoalContribution(walletId, goal!.id, id),
    onSuccess: onSaved,
    onError: showError,
  });
  const askRemoveMove = async (id: number, amount: number, date: string) => {
    const ok = await confirm({
      title: t("goals.confirmDeleteMoveTitle"),
      body: t("goals.confirmDeleteMoveBody", {
        amount: `${amount < 0 ? "−" : "+"}${money(Math.abs(amount))}`,
        date: day(date),
      }),
      confirmLabel: t("goals.confirmDeleteMove"),
      danger: true,
    });
    if (ok) removeMove.mutate(id);
  };

  const closed = goal?.closed ?? false;
  // How it is getting there, off a phone's card (#924): its pace and the
  // month that brings it to the target.
  const pace = goal && !closed && !goal.reached ? status(goal).sub : undefined;
  const subtitle = !goal
    ? undefined
    : goal.targetDate
      ? t("goals.sheet.subtitleBy", {
          saved: money(goal.saved),
          target: money(goal.targetAmount),
          month: month(monthIndex(goal.targetDate)),
        })
      : t("goals.sheet.subtitle", { saved: money(goal.saved), target: money(goal.targetAmount) });

  return (
    <SideSheet
      opened={opened}
      onClose={onClose}
      testId="goal-sheet"
      covered={covered}
      title={goal ? goal.name : t("goals.sheet.addTitle")}
      subtitle={subtitle}
      subtitleSensitive={!!goal}
      headerActions={
        goal && (
          <Menu position="bottom-end" withinPortal>
            <Menu.Target>
              <ActionIcon
                variant="default"
                size={ENTRY_SHEET.headerButton}
                aria-label={t("goals.actionsFor", { name: goal.name })}
              >
                <IconDots size={17} />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              {closed ? (
                <Menu.Item onClick={() => actions.onReopen(goal)}>
                  {t("goals.menu.reopen")}
                </Menu.Item>
              ) : goal.reached ? (
                <Menu.Item onClick={() => actions.onClose(goal)}>{t("goals.menu.close")}</Menu.Item>
              ) : (
                <Menu.Item onClick={() => actions.onGiveUp(goal)}>
                  {t("goals.menu.giveUp")}
                </Menu.Item>
              )}
              <PinMenuItem target={{ kind: "goal", id: goal.id }} />
              <Menu.Divider />
              <Menu.Item color="red" onClick={() => actions.onDelete(goal)}>
                {t("goals.menu.delete")}
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        )
      }
      foot={
        <>
          <Button variant="default" onClick={onClose}>
            {t("goals.sheet.cancel")}
          </Button>
          <Button
            onClick={() => save.mutate()}
            loading={save.isPending}
            disabled={!name.trim() || targetMinor <= 0}
          >
            {t("goals.sheet.save")}
          </Button>
        </>
      }
    >
      <TextInput
        label={t("goals.sheet.name")}
        value={name}
        onChange={(e) => setName(e.currentTarget.value)}
        data-autofocus
      />
      <div className={classes.pair}>
        <TextInput
          label={t("goals.sheet.target")}
          value={target}
          onChange={(e) => setTarget(e.currentTarget.value)}
          inputMode="decimal"
          classNames={{ input: classes.mono }}
          rightSection={
            <Text size="sm" c="dimmed">
              {fmt.symbol}
            </Text>
          }
        />
        <TextInput
          type="date"
          label={t("goals.sheet.by")}
          value={targetDate}
          onChange={(e) => setTargetDate(e.currentTarget.value)}
        />
      </div>
      <div>
        <Select
          label={t("goals.sheet.keptIn")}
          placeholder={t("goals.sheet.noAccount")}
          data={accounts
            .filter((a) => !a.closed || String(a.id) === accountId)
            .map((a) => ({ value: String(a.id), label: a.name }))}
          value={accountId}
          onChange={setAccountId}
          clearable
          searchable
        />
        <Text className={classes.note} mt={6}>
          {t("goals.sheet.keptInNote")}
        </Text>
      </div>
      <WrapText label={t("goals.sheet.note")} value={note} onChange={setNote} />

      {goal && (
        <>
          {pace && (
            <Text className={classes.note} data-testid="goal-pace" data-cb-sensitive>
              {pace}
            </Text>
          )}
          {!closed && (repeats.data?.length ?? 0) > 0 && (
            <>
              <div className={classes.movesHead}>{t("goals.repeat.heading")}</div>
              {repeats.data!.map((r, i) => (
                <div key={r.id} className={classes.scheduled} data-testid="goal-repeat">
                  <IconRepeat size={18} aria-hidden />
                  <div>
                    <Text size="sm" fw={600} data-cb-sensitive>
                      {repeatTitle(r)}
                    </Text>
                    <span className={classes.note} data-cb-sensitive={r.note ? true : undefined}>
                      {[repeatSub(r), r.note].filter(Boolean).join(" · ")}
                    </span>
                  </div>
                  <ActionIcon
                    variant="default"
                    size={ENTRY_SHEET.headerButton}
                    aria-label={t("goals.repeat.edit", { name: repeatName(r, i) })}
                    onClick={() => onEditRepeat(goal, r)}
                  >
                    <IconPencil size={17} />
                  </ActionIcon>
                  <ActionIcon
                    variant="default"
                    size={ENTRY_SHEET.headerButton}
                    aria-label={t("goals.repeat.delete", { name: repeatName(r, i) })}
                    onClick={() => void askRemoveRepeat(r)}
                  >
                    <IconTrash size={17} />
                  </ActionIcon>
                </div>
              ))}
            </>
          )}

          <div className={classes.movesHead}>
            {t("goals.sheet.moves")}
            {!closed && (
              <span className={classes.chips}>
                <Button
                  size="compact-sm"
                  variant="default"
                  className={classes.rowButton}
                  leftSection={<IconPlus size={14} />}
                  onClick={() => actions.onPutIn(goal)}
                >
                  {t("goals.money.putIn")}
                </Button>
                <Button
                  size="compact-sm"
                  variant="default"
                  className={classes.rowButton}
                  leftSection={<IconMinus size={14} />}
                  disabled={goal.saved <= 0}
                  onClick={() => actions.onTakeOut(goal)}
                >
                  {t("goals.money.takeOut")}
                </Button>
              </span>
            )}
          </div>
          {closed && (
            <span className={classes.note}>
              {t("goals.sheet.closedNote", { date: day(goal.closedOn!) })}
            </span>
          )}
          <div className={classes.moves} data-testid="goal-moves">
            {(moves.data ?? []).length === 0 ? (
              <span className={classes.note}>
                {moves.isSuccess ? t("goals.sheet.noMoves") : " "}
              </span>
            ) : (
              (moves.data ?? []).map((c) => (
                <div key={c.id} className={classes.move}>
                  <span className={classes.dim}>{cellDate(c.date)}</span>
                  <span className={classes.dim} data-scheduled={c.scheduled || undefined}>
                    {!c.scheduled
                      ? c.note
                      : c.note
                        ? t("goals.repeat.mark", { note: c.note })
                        : t("goals.repeat.markOnly")}
                  </span>
                  <span
                    className={classes.mono}
                    style={{ color: c.amount > 0 ? "var(--cb-positive)" : "var(--cb-negative)" }}
                  >
                    {c.amount < 0 ? "−" : "+"}
                    {money(Math.abs(c.amount))}
                  </span>
                  {closed ? (
                    <span />
                  ) : (
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      size={26}
                      aria-label={t("goals.sheet.deleteMove")}
                      onClick={() => void askRemoveMove(c.id, c.amount, c.date)}
                    >
                      <IconTrash size={15} />
                    </ActionIcon>
                  )}
                </div>
              ))
            )}
          </div>
        </>
      )}
    </SideSheet>
  );
}
