import {
  Button,
  Checkbox,
  Input,
  NumberInput,
  SegmentedControl,
  Select,
  Text,
  TextInput,
} from "@mantine/core";
import { IconCheck, IconMinus, IconPlus } from "@tabler/icons-react";
import { notifications } from "@mantine/notifications";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  addGoalContribution,
  closeGoal,
  createGoalRepeat,
  type GoalRepeat,
  listGoalRepeats,
  type ScheduleUnit,
  updateGoalRepeat,
} from "../../api/client";
import { SideSheet } from "../../components/SideSheet";
import { type MoneyFormat, minorToInput } from "../../money";
import { useAmountParser } from "../../useAmountParser";
import { type GoalLine, monthIndex, repeatDates } from "./goalList";
import { type Money, useMonthName } from "./goalWords";
import classes from "./goals.module.css";
import { notifyError } from "../../notifyError";
import { WrapText } from "../../components/WrapText";
import { useDateFormat } from "../../dates";

export type Direction = "in" | "out";

type Until = "reached" | "date" | "always";

const UNITS: ScheduleUnit[] = ["day", "week", "month", "year"];

/**
 * Money into or out of a goal, in the sheet beside the page (#572). Putting
 * in starts from this month's share; when the amount reaches the target, the
 * goal can be closed with it, ticked by default. With Repeat on the movement
 * is scheduled instead (#966); given a repeat, the sheet edits it.
 */
export function MoneySheet({
  opened,
  onClose,
  walletId,
  goal,
  direction: initial,
  fmt,
  money,
  today,
  onSaved,
  repeat = null,
}: {
  opened: boolean;
  onClose: () => void;
  walletId: number;
  goal: GoalLine | null;
  direction: Direction;
  fmt: MoneyFormat;
  money: Money;
  today: string;
  onSaved: () => void;
  repeat?: GoalRepeat | null;
}) {
  const { t } = useTranslation();
  const parseAmount = useAmountParser();
  const month = useMonthName();
  const showDate = useDateFormat();
  const everyErrorId = useId();
  const input = (minor: number) => minorToInput(minor, fmt.fracDigits, fmt.decimalChar);

  const [direction, setDirection] = useState<Direction>(initial);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [note, setNote] = useState("");
  const [closeIt, setCloseIt] = useState(true);
  const [repeating, setRepeating] = useState(false);
  const [everyN, setEveryN] = useState<number | string>(1);
  const [unit, setUnit] = useState<ScheduleUnit>("month");
  const [until, setUntil] = useState<Until>("reached");
  const [endDate, setEndDate] = useState("");
  // The end date is judged once left, or on trying to save.
  const [endLeft, setEndLeft] = useState(false);

  // Seeded on opening, during render, so a second opening starts afresh.
  const openKey = opened && goal ? `${goal.id}:${initial}:${repeat?.id ?? ""}` : null;
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  if (openKey !== openedFor) {
    setOpenedFor(openKey);
    if (openKey !== null && goal) {
      setDirection(initial);
      setAmount(
        repeat
          ? input(Math.abs(repeat.amount))
          : initial === "in" && goal.need
            ? input(goal.need)
            : "",
      );
      setDate(repeat?.nextDate ?? today);
      setNote(repeat?.note ?? "");
      setCloseIt(true);
      setRepeating(repeat != null);
      setEveryN(repeat?.everyN ?? 1);
      setUnit(repeat?.unit ?? "month");
      setUntil(!repeat || repeat.untilReached ? "reached" : repeat.endDate ? "date" : "always");
      setEndDate(repeat?.endDate ?? "");
      setEndLeft(false);
    }
  }

  const magnitude = parseAmount(amount, fmt.fracDigits, fmt.decimalChar) ?? 0;
  const saved = goal?.saved ?? 0;
  const target = goal?.targetAmount ?? 0;
  const after = saved + (direction === "in" ? magnitude : -magnitude);
  const reaches =
    !!goal && !repeating && direction === "in" && !goal.reached && magnitude > 0 && after >= target;
  const closing = reaches && closeIt;
  // A scheduled take-out takes what there is on its day.
  const tooMuch = !repeating && direction === "out" && magnitude > saved;

  // Only a put-in can run until the target, and only towards one not met.
  const canReach = direction === "in" && (!goal?.reached || !!repeat?.untilReached);
  const ends: Until = until === "reached" && !canReach ? "always" : until;
  const every = Number(everyN);
  const cadenceOk = Number.isInteger(every) && every >= 1 && every <= 1000;
  const endError =
    ends !== "date"
      ? null
      : !endDate
        ? t("goals.repeat.endMissing")
        : endDate < date
          ? t("goals.repeat.endEarly")
          : null;
  const scheduleOk = !repeating || (cadenceOk && !endError);
  const canSave = magnitude > 0 && !!date && !tooMuch && scheduleOk;

  // How many put-ins reach the target, which is where the server stops adding.
  // Another repeat of the goal moves that day, so the number is only said of the
  // sole one.
  const repeats = useQuery({
    queryKey: ["goalRepeats", walletId, goal?.id],
    queryFn: () => listGoalRepeats(walletId, goal!.id),
    enabled: opened && goal != null && repeating,
  });
  const alone = !!repeats.data && repeats.data.every((r) => r.id === repeat?.id);
  const cap =
    ends === "reached" && magnitude > 0
      ? Math.ceil(Math.max(target - saved, 0) / magnitude)
      : undefined;
  const count = alone && cadenceOk && !endError ? (cap ?? 0) : 0;

  // What the server adds on saving, up to its own today (in UTC) and its cap,
  // and the dates that follow. A take-out stops counting at an empty goal.
  const dates =
    repeating && date && cadenceOk && !endError
      ? repeatDates(date, unit, every, 1003, repeat)
          .filter((d) => ends !== "date" || d <= endDate)
          .slice(0, cap)
      : [];
  const serverToday = new Date().toISOString().slice(0, 10);
  const due = Math.min(dates.filter((d) => d <= serverToday).length, 1000);
  const added =
    direction === "out" && magnitude > 0 ? Math.min(due, Math.ceil(saved / magnitude)) : due;
  const next = dates.slice(due, due + 3);
  // The last take-out due gets only what is left.
  const capped = direction === "out" && due * magnitude > saved;
  const now =
    added > 0 &&
    (capped
      ? t("goals.repeat.nowOutCapped", { count: added, amount: money(saved) })
      : t(direction === "in" ? "goals.repeat.nowIn" : "goals.repeat.nowOut", { count: added }));
  const later = [
    next.length > 0 &&
      t(added > 0 ? "goals.repeat.then" : "goals.repeat.next", {
        dates: next.map((d) => showDate(d)).join(", "),
      }),
    count > 0 && t("goals.repeat.count", { count }),
  ]
    .filter(Boolean)
    .join(" ");

  const save = useMutation({
    mutationFn: async () => {
      if (repeating) {
        const body = {
          date,
          amount: direction === "in" ? magnitude : -magnitude,
          note: note.trim(),
          unit,
          everyN: every,
          untilReached: ends === "reached",
          endDate: ends === "date" ? endDate : null,
        };
        await (repeat
          ? updateGoalRepeat(walletId, goal!.id, repeat.id, body)
          : createGoalRepeat(walletId, goal!.id, body));
        return;
      }
      await addGoalContribution(walletId, goal!.id, {
        date,
        amount: direction === "in" ? magnitude : -magnitude,
        note: note.trim(),
      });
      if (closing) await closeGoal(walletId, goal!.id, today);
    },
    onSuccess: () => {
      if (repeating && !repeat) {
        notifications.show({ color: "green", message: t("goals.repeat.done"), autoClose: 1600 });
      }
      onSaved();
      onClose();
    },
    onError: (err: unknown) => {
      // The money may have gone in before the close failed.
      onSaved();
      notifyError(err);
    },
  });

  // Mounted closed before the first opening, or the Drawer never learns where
  // the focus was and leaves it on the page on closing.
  if (!goal) {
    return (
      <SideSheet opened={false} onClose={onClose} title="">
        {null}
      </SideSheet>
    );
  }

  const subtitle = goal.reached
    ? t("goals.money.subtitleReached", { saved: money(saved), target: money(target) })
    : goal.need != null && goal.targetDate && !goal.pastDate
      ? t("goals.money.subtitleShare", {
          saved: money(saved),
          target: money(target),
          need: money(goal.need),
          month: month(monthIndex(goal.targetDate)),
        })
      : t("goals.money.subtitle", {
          saved: money(saved),
          target: money(target),
          left: money(goal.left),
        });

  return (
    <SideSheet
      opened={opened}
      onClose={onClose}
      testId="goal-money-sheet"
      title={
        repeat
          ? t("goals.repeat.editTitle")
          : direction === "in"
            ? t("goals.money.titleIn", { name: goal.name })
            : t("goals.money.titleOut", { name: goal.name })
      }
      subtitle={subtitle}
      subtitleSensitive
      foot={
        <>
          <Button variant="default" onClick={onClose}>
            {t("goals.money.cancel")}
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!canSave}>
            {repeat
              ? t("goals.sheet.save")
              : repeating
                ? t("goals.repeat.schedule")
                : closing
                  ? t("goals.money.putInAndClose")
                  : direction === "in"
                    ? t("goals.money.putIn")
                    : t("goals.money.takeOut")}
          </Button>
        </>
      }
    >
      <SegmentedControl
        fullWidth
        aria-label={t("goals.money.direction")}
        value={direction}
        onChange={(v) => setDirection(v as Direction)}
        data={[
          {
            value: "in",
            label: (
              <span className={classes.fold} style={{ fontWeight: "inherit" }}>
                <IconPlus size={14} /> {t("goals.money.putIn")}
              </span>
            ),
          },
          {
            value: "out",
            label: (
              <span className={classes.fold} style={{ fontWeight: "inherit" }}>
                <IconMinus size={14} /> {t("goals.money.takeOut")}
              </span>
            ),
          },
        ]}
      />
      <TextInput
        label={t("goals.money.amount")}
        value={amount}
        onChange={(e) => setAmount(e.currentTarget.value)}
        inputMode="decimal"
        size="md"
        classNames={{ input: classes.mono }}
        rightSection={
          <Text size="sm" c="dimmed">
            {fmt.symbol}
          </Text>
        }
        error={
          tooMuch && (
            <span data-cb-sensitive>{t("goals.money.tooMuch", { saved: money(saved) })}</span>
          )
        }
        data-autofocus
        onKeyDown={(e) => {
          if (e.key !== "Enter" || save.isPending) return;
          if (canSave) save.mutate();
          else setEndLeft(true);
        }}
      />
      {direction === "in" && goal.need != null && goal.need > 0 && (
        <Button
          variant="default"
          size="compact-sm"
          className={classes.share}
          data-cb-sensitive
          onClick={() => setAmount(input(goal.need!))}
        >
          {t("goals.money.share", { amount: money(goal.need) })}
        </Button>
      )}
      <div className={classes.pair}>
        <TextInput
          type="date"
          label={t(repeat ? "goals.repeat.nextDate" : "goals.money.date")}
          value={date}
          onChange={(e) => setDate(e.currentTarget.value)}
        />
        <WrapText label={t("goals.money.note")} value={note} onChange={setNote} />
      </div>
      <div className={classes.repeat}>
        {!repeat && (
          <Checkbox
            label={t("goals.repeat.label")}
            description={direction === "in" ? t("goals.repeat.hintIn") : t("goals.repeat.hintOut")}
            checked={repeating}
            labelPosition="left"
            classNames={{
              body: classes.switchBody,
              labelWrapper: classes.switchWords,
              label: classes.switchLabel,
            }}
            onChange={(e) => setRepeating(e.currentTarget.checked)}
          />
        )}
        {repeating && (
          <>
            <div className={classes.pair}>
              <div>
                <div className={classes.cadence}>
                  <NumberInput
                    label={t("schedules.everyN")}
                    min={1}
                    max={1000}
                    allowDecimal={false}
                    clampBehavior="none"
                    hideControls
                    error={!cadenceOk}
                    aria-describedby={cadenceOk ? undefined : everyErrorId}
                    classNames={{ input: classes.everyInput }}
                    value={everyN}
                    onChange={setEveryN}
                  />
                  <Select
                    aria-label={t("schedules.unit")}
                    data={UNITS.map((u) => ({
                      value: u,
                      label: t(`schedules.units.${u}`, { count: every || 1 }),
                    }))}
                    value={unit}
                    onChange={(v) => v && setUnit(v as ScheduleUnit)}
                    allowDeselect={false}
                  />
                </div>
                {!cadenceOk && (
                  <Input.Error id={everyErrorId} mt={4}>
                    {t("goals.repeat.everyError")}
                  </Input.Error>
                )}
              </div>
              <Select
                label={t("goals.repeat.until")}
                data={[
                  ...(canReach ? [{ value: "reached", label: t("goals.repeat.reached") }] : []),
                  { value: "date", label: t("goals.repeat.date") },
                  { value: "always", label: t("goals.repeat.always") },
                ]}
                value={ends}
                onChange={(v) => v && setUntil(v as Until)}
                allowDeselect={false}
              />
            </div>
            {ends === "date" && (
              <TextInput
                type="date"
                label={t("goals.repeat.endDate")}
                min={date}
                error={endLeft && endError}
                onBlur={() => setEndLeft(true)}
                value={endDate}
                onChange={(e) => setEndDate(e.currentTarget.value)}
              />
            )}
            {(now || later) && (
              <div className={classes.note} data-cb-sensitive>
                {now && (
                  <span className={classes.note} data-now>
                    {now}
                  </span>
                )}
                {later}
              </div>
            )}
          </>
        )}
      </div>
      {reaches ? (
        <>
          <span className={classes.note} data-ok data-cb-sensitive>
            <IconCheck size={14} />
            {t("goals.money.reaches", { target: money(target) })}
          </span>
          <Checkbox
            label={t("goals.money.closeOnceIn")}
            checked={closeIt}
            onChange={(e) => setCloseIt(e.currentTarget.checked)}
          />
          <span className={classes.note}>{t("goals.money.closeOnceInNote")}</span>
        </>
      ) : (
        !repeating &&
        magnitude > 0 &&
        !tooMuch && (
          <span className={classes.note} data-cb-sensitive>
            {after >= target
              ? t("goals.money.afterReached", { saved: money(after), target: money(target) })
              : t("goals.money.after", {
                  saved: money(after),
                  target: money(target),
                  left: money(target - after),
                })}
          </span>
        )
      )}
    </SideSheet>
  );
}
