import {
  ActionIcon,
  Button,
  Checkbox,
  Collapse,
  Group,
  NumberInput,
  Select,
  Switch,
  TagsInput,
  Text,
  TextInput,
  UnstyledButton,
} from "@mantine/core";
import { IconChevronDown, IconTrash } from "@tabler/icons-react";
import { useMediaQuery } from "@mantine/hooks";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  applySchedulePayee,
  createPayee,
  createSchedule,
  createTemplate,
  listAccounts,
  listCategories,
  listPayees,
  listTags,
  listTemplates,
  updateSchedule,
  updateTemplate,
  type Payee,
  type Schedule,
  type ScheduleInput,
  type ScheduleProposal,
  type ScheduleUnit,
  type Split,
  type Template,
  type TemplateInput,
} from "../../api/client";
import { amountColor } from "../../amountTone";
import { todayCivil } from "../../civilDate";
import { CreatableSelect } from "../../components/CreatableSelect";
import { SideSheet } from "../../components/SideSheet";
import {
  EntryKindSwitch,
  TransferAccounts,
  type EntryKind,
} from "../../components/TransferControls";
import { startAccounts } from "../../components/transferDraft";
import { useCreateFromSheet } from "../../components/useCreateFromSheet";
import { ENTRY_SHEET } from "../../components/entrySheetTheme";
import { minorToInput } from "../../money";
import { PAYMENT_MODES } from "../../transactionEnums";
import { useAmountParser } from "../../useAmountParser";
import { notifyError } from "../../notifyError";
import { sameName } from "../../sameName";
import { WrapText } from "../../components/WrapText";
import { transferScheduleError, transferTemplateFields } from "./transferSchedule";

const UNITS: ScheduleUnit[] = ["day", "week", "month", "year"];
const WEEKEND_MODES = [0, 1, 2, 3];

/**
 * A schedule in the sheet beside the page (#546): new, or opened from the list
 * or the calendar. What a schedule needs is in view — its name, the amount, the
 * account, how often and from when, and whether it registers itself — and the
 * rest waits under More details. It took over from the Bills page's quick
 * "Add bill" form, which asked for the same first five things.
 *
 * The payee is among the things in view, and required for anything but a
 * transfer (#723): a schedule saved before that shows its payee missing at
 * once, and offers to give the new one to the transactions it registered.
 *
 * A transfer is chosen under the name, as in the add panel: From and To
 * instead of a payee and a category, and an amount that leaves the source.
 */
export function ScheduleSheet({
  opened,
  onClose,
  walletId,
  editing,
  onSaved,
  onDelete,
  walk = null,
  onSavedNext,
  seed = null,
  amount: amountOverride = null,
}: {
  opened: boolean;
  onClose: () => void;
  walletId: number;
  editing: Schedule | null;
  onSaved: () => void;
  onDelete: (s: Schedule) => void;
  /** Where this one is among the schedules being completed one by one. */
  walk?: { index: number; total: number } | null;
  /** Opens the next schedule of the walk after a save; false when there is none. */
  onSavedNext?: () => boolean;
  /** A recurring payment found in the transactions, to fill a new schedule from (#693). */
  seed?: ScheduleProposal | null;
  /** An amount to fill in instead of the schedule's: a raise the AI found (#699). */
  amount?: number | null;
}) {
  const { t } = useTranslation();
  const phone = useMediaQuery("(max-width: 47.99em)") ?? false;
  const createFromSheet = useCreateFromSheet(walletId, phone ? "top-center" : "bottom-left");
  const qc = useQueryClient();
  const parseAmount = useAmountParser();
  const templatesQuery = useQuery({
    queryKey: ["templates", walletId],
    queryFn: () => listTemplates(walletId),
    enabled: opened,
    // A schedule made elsewhere comes in by itself, and Save waits for its template.
    staleTime: 0,
  });
  const accountsQuery = useQuery({
    queryKey: ["accounts", walletId],
    queryFn: () => listAccounts(walletId),
    enabled: opened,
  });
  const payeesQuery = useQuery({
    queryKey: ["payees", walletId],
    queryFn: () => listPayees(walletId),
    enabled: opened,
  });
  const categoriesQuery = useQuery({
    queryKey: ["categories", walletId],
    queryFn: () => listCategories(walletId),
    enabled: opened,
  });
  const tagsQuery = useQuery({
    queryKey: ["tags", walletId],
    queryFn: () => listTags(walletId),
    enabled: opened,
  });
  const templates = templatesQuery.data ?? [];
  const accounts = accountsQuery.data ?? [];
  const payees = payeesQuery.data ?? [];
  const categories = useMemo(() => categoriesQuery.data ?? [], [categoriesQuery.data]);

  // The transaction it registers (kept in a template of its own).
  const [name, setName] = useState("");
  const [accountId, setAccountId] = useState<string | null>(null);
  const [direction, setDirection] = useState<"expense" | "income">("expense");
  const [amount, setAmount] = useState("");
  const [payeeId, setPayeeId] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [memo, setMemo] = useState("");
  // Not edited here, but a saved template brings its own.
  const [info, setInfo] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [paymentMode, setPaymentMode] = useState("0");
  // A transfer: it leaves the account above and arrives in toAccountId.
  const [isTransfer, setIsTransfer] = useState(false);
  const [toAccountId, setToAccountId] = useState<number | null>(null);
  // A split template keeps its lines (#562): they are not edited here, so the
  // amount, its direction and the category are locked and the lines go back as they are.
  const [splits, setSplits] = useState<Split[]>([]);
  const isSplit = splits.length > 0;

  // Cadence.
  const [unit, setUnit] = useState<ScheduleUnit>("month");
  const [everyN, setEveryN] = useState<number | string>(1);
  const [nextDue, setNextDue] = useState("");
  const [weekendMode, setWeekendMode] = useState("0");
  const [limited, setLimited] = useState(false);
  const [remaining, setRemaining] = useState<number | string>(12);
  const [postAdvance, setPostAdvance] = useState<number | string>(0);
  const [autoPost, setAutoPost] = useState(true);
  const [more, setMore] = useState(false);
  // Whether to give a new payee to the transactions registered without one.
  const [backfill, setBackfill] = useState(true);
  const [triedSave, setTriedSave] = useState(false);

  const account = accounts.find((a) => String(a.id) === accountId);
  const fd = account?.currencyFracDigits ?? 2;
  const dc = account?.currencyDecimalChar ?? ".";

  const fillFromTemplate = (tpl: Template, proposed?: number) => {
    // The lines of a split stay as they are, so its amount does too.
    const minor = (!tpl.isSplit && proposed) || Math.abs(tpl.amount);
    const acc = accounts.find((a) => a.id === tpl.accountId);
    setName(tpl.name);
    setAccountId(tpl.accountId != null ? String(tpl.accountId) : null);
    setDirection(tpl.amount < 0 ? "expense" : "income");
    setAmount(
      minor === 0
        ? ""
        : minorToInput(minor, acc?.currencyFracDigits ?? 2, acc?.currencyDecimalChar ?? "."),
    );
    setPayeeId(tpl.payeeId != null ? String(tpl.payeeId) : null);
    setCategoryId(tpl.categoryId != null ? String(tpl.categoryId) : null);
    setMemo(tpl.memo);
    setInfo(tpl.info);
    setTags(tpl.tags);
    setPaymentMode(String(tpl.paymentMode));
    setIsTransfer(tpl.isTransfer);
    setToAccountId(tpl.toAccountId ?? null);
    setSplits(tpl.isSplit ? (tpl.splits ?? []) : []);
  };

  // Four things seed this sheet, and they do not all arrive at once: the
  // schedule itself is there the moment it opens, while the accounts list and
  // the schedule's own template come from queries that may resolve afterwards.
  // Each gets its own key, and each adopts during render rather than in an
  // effect — an effect runs after the sheet is on screen, so the reader gets a
  // frame of the previous schedule before the right one replaces it.
  //
  // The key is null while closed, which is what makes reopening the same
  // schedule seed it again instead of keeping whatever was typed last time.

  // 1. Opening: the recurrence fields, plus blank transaction fields for a new
  //    schedule.
  const openKey = opened ? (editing ? `edit:${editing.id}` : "new") : null;
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  if (openKey !== openedFor) {
    setOpenedFor(openKey);
    if (openKey !== null) {
      const e = editing;
      setUnit(e?.unit ?? "month");
      setEveryN(e?.everyN ?? 1);
      setNextDue(e?.nextDue ?? todayCivil());
      setWeekendMode(String(e?.weekendMode ?? 0));
      setLimited(e?.remaining != null);
      setRemaining(e?.remaining ?? 12);
      setPostAdvance(e?.postAdvance ?? 0);
      setAutoPost(e?.autoPost ?? true);
      setMore(false);
      setBackfill(true);
      setTriedSave(false);
      if (!e) {
        setName("");
        setAccountId(accounts[0] ? String(accounts[0].id) : null);
        setDirection("expense");
        setAmount("");
        setPayeeId(null);
        setCategoryId(null);
        setMemo("");
        setInfo("");
        setTags([]);
        setPaymentMode("0");
        setIsTransfer(false);
        setToAccountId(null);
        setSplits([]);
      }
    }
  }

  // 2. The accounts list landing after the sheet opened: a new schedule needs a
  //    default account, and only if the reader has not already chosen one.
  const firstAccountKey = opened && !editing && accounts.length > 0 ? accounts[0].id : null;
  const [defaultedFrom, setDefaultedFrom] = useState<number | null>(null);
  if (firstAccountKey !== defaultedFrom) {
    setDefaultedFrom(firstAccountKey);
    if (firstAccountKey !== null && !accountId) setAccountId(String(firstAccountKey));
  }

  // 3. The schedule's own template landing after the sheet opened: it carries
  //    the transaction fields, which the schedule row does not.
  const editingTemplate =
    opened && editing ? (templates.find((tp) => tp.id === editing.templateId) ?? null) : null;
  const templateKey = editingTemplate
    ? `${editing?.id}:${editingTemplate.id}:${amountOverride ?? ""}`
    : null;
  const [filledFrom, setFilledFrom] = useState<string | null>(null);
  if (templateKey !== filledFrom) {
    setFilledFrom(templateKey);
    if (editingTemplate) fillFromTemplate(editingTemplate, amountOverride ?? undefined);
  }

  // 4. A proposal filling a new schedule: once it is open, and once the
  //    accounts are in, whose currency the amount is written in.
  const seedKey =
    opened && !editing && seed && accounts.length > 0 ? `${seed.payeeId}:${seed.cadence}` : null;
  const [seededFrom, setSeededFrom] = useState<string | null>(null);
  if (seedKey !== seededFrom) {
    setSeededFrom(seedKey);
    if (seed && seedKey) {
      const acc = accounts.find((a) => a.id === seed.accountId);
      setName(seed.payeeName);
      setAccountId(String(seed.accountId));
      setDirection(seed.amount < 0 ? "expense" : "income");
      setAmount(
        minorToInput(
          Math.abs(seed.amount),
          acc?.currencyFracDigits ?? 2,
          acc?.currencyDecimalChar ?? ".",
        ),
      );
      setPayeeId(String(seed.payeeId));
      setUnit(seed.unit);
      setEveryN(seed.everyN);
      setNextDue(seed.nextDue);
    }
  }

  const onPayee = (v: string | null) => {
    setPayeeId(v);
    const p = payees.find((x) => String(x.id) === v);
    if (p?.defaultCategoryId != null) setCategoryId(String(p.defaultCategoryId));
  };

  const addPayee = (name: string) =>
    createFromSheet<Payee>(
      "payees",
      () => createPayee(walletId, { name }),
      (list) => list.find((p) => sameName(p.name, name)),
    );

  const buildTemplate = (): TemplateInput => {
    const magnitude = parseAmount(amount, fd, dc) ?? 0;
    const minor = magnitude * (direction === "expense" ? -1 : 1);
    const payeeName = payees.find((x) => String(x.id) === payeeId)?.name;
    return {
      name: (name.trim() || memo || payeeName || t("schedules.untitled")).slice(0, 64),
      accountId: accountId ? Number(accountId) : null,
      // Read anew in the currency of another account, the locked amount could change.
      amount: isSplit && !isTransfer ? splits.reduce((sum, s) => sum + s.amount, 0) : minor,
      paymentMode: Number(paymentMode),
      payeeId: payeeId ? Number(payeeId) : null,
      categoryId: isSplit ? null : categoryId ? Number(categoryId) : null,
      memo,
      info,
      tags,
      isTransfer: false,
      toAccountId: null,
      splits: isSplit && !isTransfer ? splits : undefined,
      // Not edited here, and a save replaces the whole template: sent as it is,
      // or it would be wiped (#560).
      status: editingTemplate?.status,
      ...(isTransfer ? transferTemplateFields(accountId, toId, magnitude) : {}),
    };
  };

  const save = useMutation({
    mutationFn: async () => {
      const tplInput = buildTemplate();
      const tpl =
        editing != null
          ? await updateTemplate(walletId, editing.templateId, tplInput)
          : await createTemplate(walletId, tplInput);
      // The sheet seeds itself from the cached templates: the saved one goes in
      // now, or opening the schedule again before the list is fetched anew
      // shows, and a second save writes back, the values from before.
      qc.setQueryData<Template[]>(["templates", walletId], (list) =>
        list?.some((x) => x.id === tpl.id)
          ? list.map((x) => (x.id === tpl.id ? tpl : x))
          : list && [...list, tpl],
      );
      const body: ScheduleInput = {
        templateId: tpl.id,
        unit,
        everyN: Number(everyN) || 1,
        nextDue,
        weekendMode: Number(weekendMode),
        remaining: limited ? Number(remaining) : null,
        postAdvance: Number(postAdvance) || 0,
        autoPost,
      };
      const saved = editing
        ? await updateSchedule(walletId, editing.id, body)
        : await createSchedule(walletId, body);
      if (asksBackfill && backfill) await applySchedulePayee(walletId, saved.id);
      return saved;
    },
    onSuccess: () => {
      onSaved();
      if (!onSavedNext?.()) onClose();
    },
    onError: (err: unknown) => notifyError(err),
  });

  const categoryOptions = useMemo(
    () =>
      categories.map((c) => ({
        value: String(c.id),
        label: c.parentId
          ? `   ${categories.find((p) => p.id === c.parentId)?.name ?? ""} › ${c.name}`
          : c.name,
      })),
    [categories],
  );
  const splitNames = splits
    .map((sp) => categories.find((c) => c.id === sp.categoryId)?.name)
    .filter(Boolean)
    .join(", ");
  const toId = toAccountId != null ? String(toAccountId) : null;
  const transferError = isTransfer ? transferScheduleError(accounts, accountId, toId) : null;
  // Until its template is here, the sheet may still hold the schedule opened before.
  const canSave =
    (!editing || editingTemplate != null) &&
    !!accountId &&
    (parseAmount(amount, fd, dc) ?? 0) > 0 &&
    !!nextDue &&
    (!isTransfer || (!!toId && !transferError));
  const kind: EntryKind = isTransfer ? "transfer" : direction;
  const pickKind = (k: EntryKind) => {
    setIsTransfer(k === "transfer");
    if (k !== "transfer") {
      setDirection(k);
      return;
    }
    if (toAccountId == null || toId === accountId) {
      const to = startAccounts(accounts, Number(accountId)).toId;
      setToAccountId(to ? Number(to) : null);
    }
  };
  const swapAccounts = () => {
    setAccountId(toId);
    setToAccountId(accountId ? Number(accountId) : null);
  };
  const tone = isTransfer ? undefined : amountColor(direction === "expense" ? -1 : 1);
  const needsPayee = !isTransfer && !payeeId;
  // A payee set or changed on a schedule that registered transactions without one.
  const asksBackfill =
    !!editing &&
    !isTransfer &&
    !!payeeId &&
    editing.withoutPayee > 0 &&
    String(editingTemplate?.payeeId ?? "") !== payeeId;
  const lastOfWalk = walk != null && walk.index === walk.total - 1;

  return (
    <SideSheet
      opened={opened}
      onClose={onClose}
      testId="schedule-sheet"
      title={editing ? t("schedules.editTitle") : t("schedules.addTitle")}
      headerActions={
        editing && (
          <ActionIcon
            variant="subtle"
            color="red"
            size={ENTRY_SHEET.headerButton}
            aria-label={t("schedules.delete")}
            onClick={() => onDelete(editing)}
          >
            <IconTrash size={17} />
          </ActionIcon>
        )
      }
      foot={
        <>
          <Button variant="default" onClick={onClose}>
            {t("schedules.cancel")}
          </Button>
          <Button
            onClick={() => (needsPayee ? setTriedSave(true) : save.mutate())}
            loading={save.isPending}
            disabled={!canSave}
          >
            {walk && !lastOfWalk ? t("schedules.missingPayee.saveNext") : t("schedules.save")}
          </Button>
        </>
      }
    >
      {walk && (
        <Text size="sm" fw={500} c="var(--cb-attention)" data-testid="payee-walk">
          {t("schedules.missingPayee.walk", { n: walk.index + 1, total: walk.total })}
        </Text>
      )}
      {isSplit && (
        <Text size="xs" c="dimmed" data-testid="schedule-split-note">
          {t("schedules.splitNote", { count: splits.length })}
        </Text>
      )}
      <TextInput
        label={t("schedules.form.name")}
        placeholder={t("schedules.form.namePlaceholder")}
        value={name}
        onChange={(e) => setName(e.currentTarget.value)}
        data-autofocus
      />
      <EntryKindSwitch
        value={kind}
        onChange={pickKind}
        disabled={
          isSplit ? (["expense", "income", "transfer"] as const).filter((k) => k !== kind) : []
        }
      />
      {isTransfer && (
        <TransferAccounts
          options={accounts.map((a) => ({ value: String(a.id), label: a.name }))}
          fromId={accountId}
          toId={toId}
          onFrom={setAccountId}
          onTo={(v) => setToAccountId(Number(v))}
          onSwap={swapAccounts}
          error={
            transferError === "same"
              ? t("transfers.sameAccount")
              : transferError === "currency"
                ? t("schedules.transferCurrency")
                : undefined
          }
        />
      )}
      <TextInput
        className="cb-amount"
        label={t("transactions.amount")}
        value={amount}
        onChange={(e) => setAmount(e.currentTarget.value)}
        inputMode="decimal"
        disabled={isSplit}
        leftSection={
          <span className="cb-amount-sign" aria-hidden style={{ color: tone }}>
            {isTransfer ? "⇄" : direction === "expense" ? "−" : "+"}
          </span>
        }
        leftSectionWidth={ENTRY_SHEET.sign.section}
        leftSectionPointerEvents="all"
        rightSection={
          <Text size="xs" c="dimmed">
            {account?.currencyCode}
          </Text>
        }
        rightSectionWidth={48}
        styles={{ input: { color: tone } }}
      />
      {!isTransfer && (
        <CreatableSelect
          label={t("transactions.payee")}
          description={t("schedules.form.payeeHint")}
          withAsterisk
          data={payees.map((p) => ({ value: String(p.id), label: p.name }))}
          names={payees.map((p) => p.name)}
          createLabel={(n) => t("transactions.addPayee", { name: n })}
          onCreate={addPayee}
          value={payeeId}
          onChange={onPayee}
          error={
            needsPayee && (triedSave || editingTemplate != null)
              ? t("schedules.form.payeeRequired")
              : undefined
          }
          clearable
        />
      )}
      {asksBackfill && (
        <Checkbox
          checked={backfill}
          onChange={(e) => setBackfill(e.currentTarget.checked)}
          label={t("schedules.form.applyPayee", { count: editing.withoutPayee })}
          description={t("schedules.form.applyPayeeHint")}
          data-testid="payee-backfill"
        />
      )}
      {!isTransfer && (
        <Select
          label={t("transactions.account")}
          data={accounts.map((a) => ({ value: String(a.id), label: a.name }))}
          value={accountId}
          onChange={setAccountId}
          allowDeselect={false}
          searchable
        />
      )}
      <TagsInput
        label={t("transactions.tags")}
        data={tagsQuery.data ?? []}
        value={tags}
        onChange={setTags}
      />
      <Group grow gap={ENTRY_SHEET.pairGap} align="flex-start">
        <NumberInput label={t("schedules.everyN")} min={1} value={everyN} onChange={setEveryN} />
        <Select
          label={t("schedules.unit")}
          data={UNITS.map((u) => ({
            value: u,
            label: t(`schedules.units.${u}`, { count: Number(everyN) || 1 }),
          }))}
          value={unit}
          onChange={(v) => v && setUnit(v as ScheduleUnit)}
          allowDeselect={false}
        />
      </Group>
      <TextInput
        type="date"
        label={t("schedules.nextDue")}
        value={nextDue}
        onChange={(e) => setNextDue(e.currentTarget.value)}
      />
      <Switch
        label={t("schedules.autoPost")}
        description={t("schedules.form.autoPostHint")}
        checked={autoPost}
        onChange={(e) => setAutoPost(e.currentTarget.checked)}
      />

      <UnstyledButton
        onClick={() => setMore((v) => !v)}
        aria-expanded={more}
        style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}
        fw={600}
        fz={14}
        py={6}
      >
        {t("transactions.moreDetails")}
        <IconChevronDown
          size={16}
          style={{ transform: more ? "rotate(180deg)" : undefined, transition: "transform 150ms" }}
        />
      </UnstyledButton>
      <Collapse expanded={more}>
        <div style={{ display: "flex", flexDirection: "column", gap: ENTRY_SHEET.gap }}>
          {!editing && templates.length > 0 && (
            <Select
              label={t("schedules.fromTemplate")}
              placeholder={t("schedules.fromTemplatePlaceholder")}
              data={templates.map((tpl) => ({ value: String(tpl.id), label: tpl.name }))}
              value={null}
              onChange={(v) => {
                const tpl = templates.find((tp) => String(tp.id) === v);
                if (tpl) fillFromTemplate(tpl);
              }}
              searchable
              clearable
            />
          )}
          {!isTransfer && (
            <Select
              label={t("transactions.category")}
              data={categoryOptions}
              value={isSplit ? null : categoryId}
              onChange={setCategoryId}
              placeholder={
                isSplit ? t("schedules.splitCategories", { names: splitNames }) : undefined
              }
              disabled={isSplit}
              searchable
              clearable
            />
          )}
          <WrapText label={t("transactions.memo")} value={memo} onChange={setMemo} />
          {!isTransfer && (
            <Select
              label={t("transactions.paymentMode")}
              data={PAYMENT_MODES.map((m) => ({ value: String(m), label: t(`paymentModes.${m}`) }))}
              value={paymentMode}
              onChange={(v) => v && setPaymentMode(v)}
              allowDeselect={false}
            />
          )}
          <Select
            label={t("schedules.weekendMode")}
            data={WEEKEND_MODES.map((m) => ({
              value: String(m),
              label: t(`schedules.weekend.${m}`),
            }))}
            value={weekendMode}
            onChange={(v) => v && setWeekendMode(v)}
            allowDeselect={false}
          />
          <NumberInput
            label={t("schedules.postAdvance")}
            min={0}
            value={postAdvance}
            onChange={setPostAdvance}
          />
          <Switch
            label={t("schedules.limit")}
            checked={limited}
            onChange={(e) => setLimited(e.currentTarget.checked)}
          />
          {limited && (
            <NumberInput
              label={t("schedules.remaining")}
              min={1}
              value={remaining}
              onChange={setRemaining}
            />
          )}
        </div>
      </Collapse>
    </SideSheet>
  );
}
