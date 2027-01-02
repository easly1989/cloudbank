import {
  ActionIcon,
  Alert,
  Anchor,
  Button,
  Collapse,
  Drawer,
  Group,
  Menu,
  NumberFormatter,
  ScrollArea,
  Select,
  Stack,
  Switch,
  TagsInput,
  Text,
  TextInput,
  Tooltip,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import {
  IconAdjustments,
  IconChevronDown,
  IconDeviceFloppy,
  IconDots,
  IconSearch,
  IconSparkles,
  IconSquare,
  IconSquareCheck,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Fragment,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { errorColor } from "../amountTone";
import { useAuth } from "../auth/AuthProvider";
import { useAskPastLimit } from "./aiLimit";
import { ConfirmingContext, useConfirm } from "./confirmContext";
import { CreatableSelect } from "./CreatableSelect";
import {
  ENTRY_FIELDS,
  type EntryField,
  type Placement,
  lastEntryDate,
  packRows,
  placements,
  rememberEntryDate,
} from "./entryFields";
import { StatusPicker } from "./StatusPicker";

import {
  type Account,
  type Category,
  type ParsedEntry,
  type Payee,
  type Split,
  type Template,
  type Transaction,
  type TransactionInput,
  createCategory,
  createPayee,
  createTemplate,
  createTransaction,
  createTransfer,
  findDuplicateTransactions,
  getPayeeLast,
  getTransfer,
  updateTransfer,
  AI_SETTINGS_KEY,
  getAISettings,
  listAccounts,
  listCategories,
  listPayees,
  listTags,
  listVehicles,
  parseEntry,
  suggestAssignment,
  suggestCategory,
  updateTransaction,
  uploadAttachment,
} from "../api/client";
import { formatMinor, minorToInput, parseMinor } from "../money";
import { useDateFormat } from "../dates";
import { accountFormat } from "../pages/accounts/accountList";
import { holds } from "../pages/categories/categoryTree";
import { sameName } from "../sameName";
import { PAYMENT_MODES } from "../transactionEnums";
import { useAmountParser } from "../useAmountParser";
import { AttachmentsField } from "./AttachmentsField";
import { ENTRY_SHEET } from "./entrySheetTheme";
import { todayCivil } from "../civilDate";
import { ErrorMessage } from "./ErrorMessage";
import { ReceiptScan } from "./ReceiptScan";
import { SharedText } from "./SharedText";
import { useCreateFromSheet } from "./useCreateFromSheet";
import { WrapText } from "./WrapText";
import { categoryOptionsOf } from "./categoryOptions";
import { EntryKindSwitch, TransferAccounts, type EntryKind } from "./TransferControls";
import {
  startAccounts,
  transferBody,
  transferFigures,
  transferInvalid,
  transferSeed,
} from "./transferDraft";

// How a save resolves: close the sheet, or stay open for another entry — with
// the fields cleared, or kept when "keep the fields" is ticked. Editing always
// closes.
type SaveMode = "close" | "new";

/**
 * Sends an edit; null when it was given up, and the sheet stays open.
 * `unreconciles`: the reader picked a status that is not reconciled.
 */
export type SendEdit = <T>(
  edit: (known?: number) => Promise<T>,
  unreconciles?: boolean,
) => Promise<T | null>;
const sendAsIs: SendEdit = (edit) => edit();

export function TransactionForm({
  opened,
  onClose,
  walletId,
  account,
  editing,
  duplicate,
  editingTransferId = null,
  duplicateTransferId = null,
  onSaved,
  templates,
  onTemplateSaved,
  startKind,
  shared,
  listsOnOpen = false,
  sendEdit = sendAsIs,
}: {
  opened: boolean;
  onClose: () => void;
  walletId: number;
  account: Account;
  editing: Transaction | null;
  /** Pre-fill a NEW transaction from this row (create, not update). */
  duplicate?: Transaction | null;
  /** A transfer to edit, or to copy into a new one: the panel opens on Transfer. */
  editingTransferId?: number | null;
  duplicateTransferId?: number | null;
  /** Called with the id of the row that was saved, so it can be marked. */
  onSaved: (savedId?: number) => void;
  templates: Template[];
  onTemplateSaved: () => void;
  /** What a new entry starts as: the home-screen shortcuts (#702), and
      Transfer on the Accounts page. */
  startKind?: EntryKind;
  /** Text shared from another app, such as a bank's notification (#702). */
  shared?: string;
  /** Load the lists when the sheet first opens, not with the page (#876). */
  listsOnOpen?: boolean;
  /** The register's asks first when the edit touches a reconciled transaction. */
  sendEdit?: SendEdit;
}) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  // Save may ask first: the Escape that answers it must not close the sheet.
  const asking = useContext(ConfirmingContext);
  const navigate = useNavigate();
  const parseAmount = useAmountParser();
  const { user } = useAuth();
  const qc = useQueryClient();
  const formatDate = useDateFormat();
  // Which fields sit in the base and which under More details, and what a new
  // entry starts from: the reader's own choices, from Settings.
  const place = placements(user?.preferences?.entryFields);
  const entryDefaults = user?.preferences?.entryDefaults;
  const startDate = () => (entryDefaults?.date === "last" ? lastEntryDate() : null) ?? todayCivil();
  const startStatus = entryDefaults?.status ?? 0;
  // The sheet stays mounted while closed. On the overview, which only opens it
  // for a new entry, its lists load when it first opens, not with the page
  // (#876); the register and Review load them with the page as before, so an
  // edit opened there shows its payee, category, tags and vehicle at once.
  const [wasOpened, setWasOpened] = useState(opened);
  if (opened && !wasOpened) setWasOpened(true);
  const listsWanted = !listsOnOpen || wasOpened;
  const payeesQuery = useQuery({
    queryKey: ["payees", walletId],
    queryFn: () => listPayees(walletId),
    enabled: listsWanted,
  });
  const categoriesQuery = useQuery({
    queryKey: ["categories", walletId],
    queryFn: () => listCategories(walletId),
    enabled: listsWanted,
  });
  const tagsQuery = useQuery({
    queryKey: ["tags", walletId],
    queryFn: () => listTags(walletId),
    enabled: listsWanted,
  });
  const vehiclesQuery = useQuery({
    queryKey: ["vehicles", walletId],
    queryFn: () => listVehicles(walletId),
    enabled: listsWanted,
  });

  const accountsQuery = useQuery({
    queryKey: ["accounts", walletId],
    queryFn: () => listAccounts(walletId),
  });
  // A transfer being edited or copied arrives after the panel does.
  const transferSourceId = editingTransferId ?? duplicateTransferId;
  const transferQuery = useQuery({
    queryKey: ["transfer", walletId, transferSourceId],
    queryFn: () => getTransfer(walletId, transferSourceId as number),
    enabled: opened && transferSourceId != null,
  });
  const loadedTransfer = transferQuery.data;
  // Closing drops the fetched transfer, so the next opening waits for a fresh
  // copy rather than seeding from one that may be older than the transfer.
  useEffect(() => {
    if (!opened) qc.removeQueries({ queryKey: ["transfer", walletId] });
  }, [opened, qc, walletId]);
  // An existing entry keeps its kind: a transaction does not become a transfer.
  const isEditing = !!editing || editingTransferId != null;
  const [accountId, setAccountId] = useState(String(account.id));
  // The account the entry lands in, and whose currency its amount is written
  // in. Closed accounts are not offered, except the one the sheet opened on.
  const accounts = accountsQuery.data ?? [account];
  const current = accounts.find((a) => String(a.id) === accountId) ?? account;
  // A transfer being edited keeps both its accounts on offer, closed or not.
  const accountOptions = accounts
    .filter(
      (a) =>
        !a.closed ||
        a.id === account.id ||
        a.id === loadedTransfer?.fromAccountId ||
        a.id === loadedTransfer?.toAccountId,
    )
    .map((a) => ({ value: String(a.id), label: a.name }));
  const phone = useMediaQuery("(max-width: 47.99em)");
  const touch = useMediaQuery("(pointer: coarse)");
  // The sheet's own messages go where the sheet is not: the default corner,
  // bottom right, is its foot, and a toast there sits on the very buttons the
  // next entry needs — and stays, for as long as the pointer rests on it.
  const toastAt = phone ? "top-center" : "bottom-left";

  const dc = current.currencyDecimalChar;
  const fd = current.currencyFracDigits;

  const [date, setDate] = useState("");
  const [direction, setDirection] = useState<"expense" | "income">("expense");
  const [amount, setAmount] = useState("");
  // A transfer: the account it goes to (accountId is the one it leaves) and,
  // between two currencies, the amount that arrives.
  const [isTransfer, setIsTransfer] = useState(false);
  const [toId, setToId] = useState<string | null>(null);
  const [toAmount, setToAmount] = useState("");
  const [paymentMode, setPaymentMode] = useState("0");
  const [status, setStatus] = useState("0");
  const [payeeId, setPayeeId] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [vehicleId, setVehicleId] = useState<string | null>(null);
  const [memo, setMemo] = useState("");
  const [info, setInfo] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [isSplit, setIsSplit] = useState(false);
  const [splits, setSplits] = useState<SplitLine[]>([]);
  // The template the fields were filled in from, recorded on the new
  // transaction so the templates page can count its uses (#560).
  const [templateId, setTemplateId] = useState<number | null>(null);
  const [templateSearch, setTemplateSearch] = useState("");
  const foundTemplates = templates.filter((tpl) => holds(templateSearch, [tpl.name]));
  // "Save and add another" keeps every field instead of clearing them. Off each
  // time the sheet opens: it is for a run of similar entries, not a setting.
  const [keepFields, setKeepFields] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // The category a picked payee filled in, while it is still the one shown:
  // the label says where it came from, and another payee may replace it.
  const [fromPayee, setFromPayee] = useState<string | null>(null);

  // Opt-in AI category suggestion, shown only when the user has enabled and
  // keyed a provider and switched suggestions on. It fills the category from
  // the payee and the amount: the memo never goes to the model (#696).
  const aiSettings = useQuery({
    queryKey: AI_SETTINGS_KEY,
    queryFn: getAISettings,
    staleTime: 60_000,
    // The demo build has no AI to ask.
    enabled: !__DEMO__,
  });
  const aiReady = !!(aiSettings.data?.enabled && aiSettings.data?.hasKey);
  const aiSuggest = aiReady && !!aiSettings.data?.features.suggest;
  const aiEntry = aiReady && !!aiSettings.data?.features.entry;
  const aiReceipts = aiReady && !!aiSettings.data?.features.receipts;
  const askPastLimit = useAskPastLimit();
  const payeeName = useMemo(
    () => payeesQuery.data?.find((p) => String(p.id) === payeeId)?.name ?? "",
    [payeesQuery.data, payeeId],
  );
  const suggest = useMutation({
    mutationFn: () =>
      askPastLimit((confirm) => suggestCategory(walletId, { payee: payeeName, amount, confirm })),
    onSuccess: (res) => {
      if (!res) return; // the user kept to this month's limit
      if (res.category) setCategoryId(String(res.category.id));
      else
        notifications.show({
          position: toastAt,
          color: "gray",
          message: t("ai.noSuggestion"),
        });
    },
    onError: (err: unknown) =>
      notifications.show({
        position: toastAt,
        color: "red",
        message: <ErrorMessage error={err} />,
      }),
  });

  // Natural-language quick entry: describe a transaction and let the model fill
  // the fields. Only unmatched names are left blank — never invented.
  const [quickText, setQuickText] = useState("");
  // Shared text stays on screen while the sheet is open. toParse is a fresh
  // object each time the sheet opens with it, so it is read once per opening.
  const [sharedText, setSharedText] = useState("");
  const [toParse, setToParse] = useState<{ text: string } | null>(null);
  const parsedRef = useRef<{ text: string } | null>(null);
  // The fields the AI read from a sentence or a receipt; false when it read none.
  const applyEntry = (e: ParsedEntry | null, noneMessage: string) => {
    if (!e || (!e.amount && !e.payeeName && !e.memo)) {
      notifications.show({ position: toastAt, color: "gray", message: noneMessage });
      return false;
    }
    // The model writes "23.5": shown in the account's own format, "23,50".
    if (e.amount) {
      const minor = parseMinor(e.amount, fd, ".");
      setAmount(minor === null ? e.amount : minorToInput(minor, fd, dc));
    }
    setDirection(e.direction);
    if (e.date) setDate(e.date);
    if (e.memo) setMemo(e.memo);
    if (e.categoryId != null) setCategoryId(String(e.categoryId));
    if (e.payeeId != null) setPayeeId(String(e.payeeId));
    if (e.tags && e.tags.length > 0) setTags(e.tags);
    // What the AI filled under a closed More details is shown, not hidden.
    if (
      (e.memo && place.memo === "more") ||
      (e.tags?.length && place.tags === "more") ||
      (e.payeeId != null && place.payee === "more") ||
      (e.categoryId != null && place.category === "more")
    )
      setMoreOpen(true);
    return true;
  };
  // A receipt's photo (#707), shrunk; attached on Save only when asked.
  const [receipt, setReceipt] = useState<Blob | null>(null);
  const [attachReceipt, setAttachReceipt] = useState(false);
  const attachFailed = useRef<unknown>(null);
  const parse = useMutation({
    mutationFn: (text: string) =>
      askPastLimit((confirm) => parseEntry(walletId, text.trim(), confirm)),
    onSuccess: (res) => {
      if (!res) return; // the user kept to this month's limit
      // Shared text stays in the field, so the reader can see what was read.
      if (applyEntry(res.entry, t("ai.noParse")) && !sharedText) setQuickText("");
    },
    onError: (err: unknown) =>
      notifications.show({
        position: toastAt,
        color: "red",
        message: <ErrorMessage error={err} />,
      }),
  });

  // Save-mode support: modeRef carries the clicked button's intent into the
  // (async) mutation success; savingMode drives which button shows loading;
  // amountRef refocuses the amount for the next entry; savedMsg is announced.
  const modeRef = useRef<SaveMode>("close");
  const [savingMode, setSavingMode] = useState<SaveMode | null>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const payeeRef = useRef<HTMLInputElement>(null);
  // The payee leads the sheet and takes the focus while it is in view (#819).
  const payeeFirst = place.payee === "base";
  const [savedMsg, setSavedMsg] = useState("");
  // Snapshot of the form as opened, to detect unsaved edits (dirty) for the
  // discard guard on Cancel / ✕ / Escape. State, not a ref: `dirty` is read
  // during render, and a ref read there is a value React does not promise is
  // the one this render was given.
  const [baseline, setBaseline] = useState("");
  const snapshot = () =>
    fingerprint({
      date,
      direction,
      amount,
      paymentMode,
      status,
      payeeId,
      categoryId,
      vehicleId,
      memo,
      info,
      tags,
      isSplit,
      splits,
      accountId,
      isTransfer,
      toId,
      toAmount,
    });
  const pulse = () => {
    document
      .querySelector<HTMLElement>(".txnFormContent")
      ?.animate(
        [
          { boxShadow: "0 8px 30px rgba(0,0,0,.3), 0 0 0 0 rgba(18,184,134,.7)" },
          { boxShadow: "0 8px 30px rgba(0,0,0,.3), 0 0 0 12px rgba(18,184,134,0)" },
        ],
        { duration: 750, easing: "ease-out" },
      );
  };

  const applyValues = (v: EntryValues) => {
    setDate(v.date);
    setDirection(v.direction);
    setAmount(v.amount);
    setPaymentMode(v.paymentMode);
    setStatus(v.status);
    setPayeeId(v.payeeId);
    setCategoryId(v.categoryId);
    setVehicleId(v.vehicleId);
    setMemo(v.memo);
    setInfo(v.info);
    setTags(v.tags);
    setIsSplit(v.isSplit);
    setSplits(v.splits);
    setAccountId(v.accountId);
    setIsTransfer(v.isTransfer);
    setToId(v.toId);
    setToAmount(v.toAmount);
    setFromPayee(null);
  };

  // Seed the fields when the drawer opens, during render rather than in an
  // effect: an effect runs after the drawer is already on screen, so the reader
  // gets one frame of whatever the form held last time.
  //
  // The key is null while closed, which is what makes reopening the same row
  // re-seed it — and it deliberately does NOT clear the fields on the way out,
  // because the drawer is still animating closed and emptying it is visible.
  const openingKey = opened
    ? `${editing?.id ?? "new"}:${duplicate?.id ?? ""}:${editingTransferId ?? ""}:${duplicateTransferId ?? ""}`
    : null;
  const [seededFor, setSeededFor] = useState<string | null>(null);
  if (openingKey !== seededFor) {
    setSeededFor(openingKey);
    if (openingKey !== null) {
      const fresh = !editing && !duplicate;
      const newTransfer = fresh && transferSourceId == null && startKind === "transfer";
      const init = initialValues(
        editing,
        duplicate,
        account,
        fd,
        dc,
        startDate(),
        startStatus,
        newTransfer || transferSourceId != null,
      );
      if (newTransfer) init.toId = startAccounts(accounts, account.id).toId;
      else if (fresh && startKind && startKind !== "transfer") init.direction = startKind;
      applyValues(init);
      setBaseline(fingerprint(init));
      setTemplateId(null);
      setKeepFields(false);
      setMoreOpen(
        hasDetails(init, place, account.defaultPaymentMode) || (editing?.attachmentCount ?? 0) > 0,
      );
      setSharedText(fresh && shared ? shared : "");
      setToParse(fresh && shared ? { text: shared } : null);
      setQuickText(fresh && shared ? shared : "");
      setReceipt(null);
      setAttachReceipt(false);
    }
  }
  // A transfer opened from a row fills in once it has arrived (and the accounts,
  // whose currencies its amounts are written in).
  const transferKey =
    opened && loadedTransfer && accountsQuery.data
      ? `${editingTransferId != null ? "edit" : "dup"}:${loadedTransfer.id}`
      : null;
  const [transferSeeded, setTransferSeeded] = useState<string | null>(null);
  // The tags the sheet showed when the transfer filled in: those of both
  // entries, which may differ, so they are sent back only once changed.
  const [seededTags, setSeededTags] = useState<string[]>([]);
  if (transferKey !== transferSeeded) {
    setTransferSeeded(transferKey);
    if (transferKey !== null && loadedTransfer) {
      const seed = transferSeed(loadedTransfer, accounts, editingTransferId == null);
      const init: EntryValues = {
        ...initialValues(null, null, account, fd, dc, seed.date, 0, true),
        accountId: seed.fromId,
        toId: seed.toId,
        amount: seed.fromAmount,
        toAmount: seed.toAmount,
        status: seed.status,
        memo: seed.memo,
        tags: seed.tags,
      };
      applyValues(init);
      setSeededTags(seed.tags);
      setBaseline(fingerprint(init));
      setMoreOpen(init.memo !== "" || (place.tags === "more" && seed.tags.length > 0));
    }
  }
  // With the AI's quick entry on, shared text is read at once: the fields fill
  // in, and nothing is saved until Save.
  useEffect(() => {
    if (!toParse || !aiEntry || parsedRef.current === toParse) return;
    parsedRef.current = toParse;
    parse.mutate(toParse.text);
  }, [toParse, aiEntry, parse]);

  const sign = direction === "expense" ? -1 : 1;
  const totalMinor = (parseAmount(amount, fd, dc) ?? 0) * sign;
  const splitSumMinor = splits.reduce(
    (sum, s) => sum + (parseAmount(s.amount, fd, dc) ?? 0) * sign,
    0,
  );
  const splitMismatch = isSplit && splits.length > 0 && splitSumMinor !== totalMinor;
  const figures = transferFigures(accounts, accountId, toId, amount, toAmount, parseAmount);
  const crossCurrency = isTransfer && figures.crossCurrency;
  const kind: EntryKind = isTransfer ? "transfer" : direction;
  const pickKind = (k: EntryKind) => {
    setIsTransfer(k === "transfer");
    if (k === "transfer") {
      if (!toId || toId === accountId) setToId(startAccounts(accounts, current.id).toId);
    } else setDirection(k);
  };
  // Across currencies each amount belongs to its account, so it moves with it.
  const swapAccounts = () => {
    setAccountId(toId ?? accountId);
    setToId(accountId);
    if (crossCurrency) {
      setAmount(toAmount);
      setToAmount(amount);
    }
  };

  // Duplicate warning.
  const dupQuery = useQuery({
    queryKey: ["dup", walletId, current.id, date, totalMinor],
    queryFn: () => findDuplicateTransactions(walletId, current.id, date, totalMinor),
    enabled: opened && !isEditing && !isTransfer && !!date && totalMinor !== 0,
  });
  const duplicates = (dupQuery.data ?? []).filter((d) => d.id !== editing?.id);

  const save = useMutation({
    mutationFn: async () => {
      if (isTransfer) {
        const keepTags =
          editingTransferId != null &&
          JSON.stringify([...tags].sort()) === JSON.stringify([...seededTags].sort());
        const tbody = transferBody(
          accountId,
          toId,
          date,
          figures,
          memo,
          status,
          keepTags ? undefined : tags,
        );
        const tr =
          editingTransferId != null
            ? await sendEdit((known) => updateTransfer(walletId, editingTransferId, tbody, known))
            : await createTransfer(walletId, tbody);
        if (!tr) return null;
        // The leg that sits in this register is the row to mark.
        return { id: tr.fromAccountId === account.id ? tr.txnFromId : tr.txnToId };
      }
      const body: TransactionInput = {
        accountId: current.id,
        date,
        amount: totalMinor,
        paymentMode: Number(paymentMode),
        status: Number(status),
        info,
        memo,
        payeeId: payeeId ? Number(payeeId) : null,
        categoryId: isSplit ? null : categoryId ? Number(categoryId) : null,
        vehicleId: vehicleId ? Number(vehicleId) : null,
        tags,
        splits: isSplit
          ? splits.map<Split>((s) => ({
              categoryId: s.categoryId ? Number(s.categoryId) : null,
              amount: (parseAmount(s.amount, fd, dc) ?? 0) * sign,
              memo: s.memo,
            }))
          : [],
      };
      if (!editing && templateId !== null) body.templateId = templateId;
      if (editing) {
        const picked = body.status !== editing.status;
        return sendEdit(
          // Sent knowing of a reconciled row, this one: it may have become so
          // while the sheet was open, and only a status picked here changes it.
          (known) =>
            updateTransaction(
              walletId,
              editing.id,
              known && !picked ? { ...body, status: 2 } : body,
              known,
            ),
          picked && body.status !== 2,
        );
      }
      const saved = await createTransaction(walletId, body);
      // The transaction stands even if its photo does not attach: say so, not fail.
      attachFailed.current = null;
      if (receipt && attachReceipt) {
        await uploadAttachment(
          walletId,
          saved.id,
          new File([receipt], "receipt.jpg", { type: receipt.type }),
        ).catch((err: unknown) => (attachFailed.current = err));
      }
      return saved;
    },
    onSuccess: (saved) => {
      if (!saved) return;
      onSaved(saved.id);
      void qc.invalidateQueries({ queryKey: ["payeeLast", walletId] });
      setReceipt(null);
      setAttachReceipt(false);
      if (attachFailed.current) {
        notifications.show({
          position: toastAt,
          color: "red",
          title: t("ai.receipt.attachFailed"),
          message: <ErrorMessage error={attachFailed.current} />,
        });
      }
      if (!isEditing) rememberEntryDate(date);
      // A row saved to another account does not appear in this register, so
      // say where it went rather than let it look lost.
      if (
        isTransfer ? ![current.id, Number(toId)].includes(account.id) : current.id !== account.id
      ) {
        notifications.show({
          position: toastAt,
          color: "green",
          message: t("transactions.savedTo", { account: current.name }),
        });
      }
      const mode = modeRef.current;
      if (mode === "close") {
        onClose();
        return;
      }
      // Stay open for another entry: clear the fields (keeping the date), or keep
      // them all when asked to. Flash the border, toast, announce, refocus — so
      // the save clearly registered even though the sheet stayed put.
      // Either way the form now starts from what was just saved, so closing it
      // straight away asks nothing: there is nothing unsaved to lose.
      if (!keepFields) resetFields(date);
      else setBaseline(snapshot());
      pulse();
      notifications.show({
        position: toastAt,
        color: "green",
        message: t("transactions.saved"),
        autoClose: 1400,
      });
      setSavedMsg(t(keepFields ? "transactions.savedKeepOpen" : "transactions.savedNew"));
      // A kept payee is usually paid again, so the amount is next; a cleared
      // sheet starts again from its first field.
      if (keepFields || !payeeFirst || isTransfer) {
        amountRef.current?.focus();
        amountRef.current?.select();
      } else payeeRef.current?.focus();
    },
    onError: (err: unknown) =>
      notifications.show({
        position: toastAt,
        color: "red",
        message: <ErrorMessage error={err} />,
      }),
  });

  // Reset the form to the blank new-transaction defaults (used by "Save and add
  // another"), keeping the date, and rebase the dirty snapshot so the
  // just-cleared form isn't flagged as edited.
  const resetFields = (keepDate: string) => {
    const init = {
      ...initialValues(null, null, current, fd, dc, keepDate, startStatus, isTransfer),
      toId,
    };
    applyValues(init);
    setBaseline(fingerprint(init));
    setTemplateId(null);
  };

  // Save, resolving the modal per mode (close / keep fields / clear fields).
  const submit = (mode: SaveMode) => {
    modeRef.current = mode;
    setSavingMode(mode);
    save.mutate();
  };

  // True once the form differs from how it opened — drives the discard
  // confirmation on ✕ and Escape.
  const dirty = opened && snapshot() !== baseline;
  // Until the transfer has arrived, the fields are not its own.
  const canSave = isTransfer
    ? (editingTransferId == null || transferKey !== null) &&
      !transferInvalid(date, accountId, toId, figures) &&
      !save.isPending
    : !!date && totalMinor !== 0 && !splitMismatch && !save.isPending;

  // The amount's sign is a switch, but a + or − typed in front of the figure
  // flips it as well, so the keyboard never has to leave the field.
  const onAmount = (value: string) => {
    const lead = value.trimStart()[0];
    if (lead === "+" || lead === "-" || lead === "\u2212") {
      if (!isTransfer) setDirection(lead === "+" ? "income" : "expense");
      value = value.trimStart().slice(1);
    }
    setAmount(value);
  };

  // Whether the sheet may close: at once when nothing is unsaved, otherwise
  // only once the reader agrees to lose it.
  const mayDiscard = async () =>
    !dirty ||
    (await confirm({
      title: t("transactions.confirmDiscardTitle"),
      body: t("transactions.confirmDiscardBody"),
      confirmLabel: t("transactions.confirmDiscardAction"),
      cancelLabel: t("transactions.confirmDiscardKeep"),
      danger: true,
    }));

  // Close, warning first if there are unsaved edits (✕ / Escape).
  const requestClose = async () => {
    if (await mayDiscard()) onClose();
  };

  // Apply a template into the form (user reviews, then saves).
  const applyTemplate = (id: string | null) => {
    const tpl = templates.find((x) => String(x.id) === id);
    if (!tpl) return;
    if (tpl.isTransfer) {
      const from = accounts.find((a) => a.id === tpl.accountId);
      const to = accounts.find((a) => a.id === tpl.toAccountId);
      if (!from || !to) return;
      // An account closed since is not offered. With either one closed, To is
      // left to choose, which holds Save.
      const source = from.closed ? current : from;
      const mag = Math.abs(tpl.amount);
      const shown = (a: Account) =>
        mag === 0 ? "" : minorToInput(mag, a.currencyFracDigits, a.currencyDecimalChar);
      setIsTransfer(true);
      setAccountId(String(source.id));
      setToId(from.closed || to.closed ? null : String(to.id));
      setAmount(shown(source));
      setToAmount(shown(to));
      setMemo(tpl.memo);
      setStatus(String(tpl.status));
      setTags(tpl.tags);
      setTemplateId(null);
      if (tpl.memo || (place.tags === "more" && tpl.tags.length > 0)) setMoreOpen(true);
      return;
    }
    // A template has no date or vehicle: those stay as they are.
    const next: EntryValues = {
      accountId,
      isTransfer: false,
      toId,
      toAmount: "",
      date,
      direction: tpl.amount < 0 ? "expense" : "income",
      amount: tpl.amount !== 0 ? minorToInput(Math.abs(tpl.amount), fd, dc) : "",
      paymentMode: String(tpl.paymentMode),
      status: String(tpl.status),
      payeeId: tpl.payeeId ? String(tpl.payeeId) : null,
      categoryId: tpl.categoryId ? String(tpl.categoryId) : null,
      vehicleId,
      memo: tpl.memo,
      info: tpl.info,
      tags: tpl.tags,
      isSplit: tpl.isSplit,
      splits:
        tpl.splits?.map((s) => ({
          categoryId: s.categoryId ? String(s.categoryId) : null,
          amount: splitLineInput(s.amount, tpl.amount, fd, dc),
          memo: s.memo,
        })) ?? [],
    };
    applyValues(next);
    setTemplateId(tpl.id);
    if (hasDetails(next, place, current.defaultPaymentMode)) setMoreOpen(true);
  };

  // Settings is a page of its own, so going there closes the sheet — asking
  // first, as closing it any other way would.
  const customise = async () => {
    if (!(await mayDiscard())) return;
    onClose();
    navigate("/settings/personalization#entry-fields");
  };

  const saveTemplate = useMutation({
    mutationFn: (name: string) =>
      createTemplate(
        walletId,
        isTransfer
          ? {
              name,
              isTransfer: true,
              accountId: current.id,
              toAccountId: toId ? Number(toId) : null,
              amount: -figures.fromMinor,
              memo,
              status: Number(status),
              tags,
            }
          : {
              name,
              accountId: current.id,
              amount: totalMinor,
              paymentMode: Number(paymentMode),
              status: Number(status),
              info,
              memo,
              payeeId: payeeId ? Number(payeeId) : null,
              categoryId: isSplit ? null : categoryId ? Number(categoryId) : null,
              tags,
              splits: isSplit
                ? splits.map<Split>((s) => ({
                    categoryId: s.categoryId ? Number(s.categoryId) : null,
                    amount: (parseAmount(s.amount, fd, dc) ?? 0) * sign,
                    memo: s.memo,
                  }))
                : [],
            },
      ),
    onSuccess: () => {
      onTemplateSaved();
      notifications.show({
        position: toastAt,
        color: "green",
        message: t("templates.saved"),
      });
    },
    onError: (err: unknown) =>
      notifications.show({
        position: toastAt,
        color: "red",
        message: <ErrorMessage error={err} />,
      }),
  });

  const payeeOptions = (payeesQuery.data ?? []).map((p) => ({
    value: String(p.id),
    label: p.name,
  }));
  const categoryOptions = useMemo(
    () => categoryOptionsOf(categoriesQuery.data ?? []),
    [categoriesQuery.data],
  );
  const categoryNames = (categoriesQuery.data ?? []).map((c) => c.name);
  const payeeNames = (payeesQuery.data ?? []).map((p) => p.name);

  const createFromSheet = useCreateFromSheet(walletId, toastAt);
  // A category made here is top level, and an expense or an income as the
  // amount's sign says; subcategories are still made on the Categories page.
  const addCategory = (name: string) =>
    createFromSheet<Category>(
      "categories",
      () => createCategory(walletId, { name, isIncome: direction === "income" }),
      (list) => list.find((c) => c.parentId == null && sameName(c.name, name)),
    );
  const addPayee = (name: string) =>
    createFromSheet<Payee>(
      "payees",
      () => createPayee(walletId, { name }),
      (list) => list.find((p) => sameName(p.name, name)),
    );

  const vehicleOptions = (vehiclesQuery.data ?? []).map((v) => ({
    value: String(v.id),
    label: v.name,
  }));

  // Apply-on-manual: when adding a transaction, the first matching rule fills
  // any empty payee/category/payment-mode fields and adds its tags (the user
  // can still override). A rule can read the tags too, so a tag just added
  // asks again: withTags is the list as it is about to be.
  //
  // A payee just picked asks too (#819): with the memo under More details, it
  // is the field a new entry fills. The picked payee and the category it filled
  // are passed in, as this render's state does not hold them yet.
  const runSuggest = async (
    now: { tags?: string[]; payee?: string | null; category?: string | null } = {},
  ) => {
    if (isEditing || isTransfer) return;
    const withTags = now.tags ?? tags;
    const pid = now.payee !== undefined ? now.payee : payeeId;
    const cat = now.category !== undefined ? now.category : categoryId;
    const name = (payeesQuery.data ?? []).find((p) => String(p.id) === pid)?.name ?? "";
    if (!memo.trim() && !name && withTags.length === 0) return;
    try {
      const res = await suggestAssignment(walletId, memo, name, current.id, withTags);
      if (!res.matched) return;
      const filled: EntryField[] = [];
      if (!pid && res.payeeId != null) {
        setPayeeId(String(res.payeeId));
        filled.push("payee");
      }
      if (!isSplit && !cat && res.categoryId != null) {
        setCategoryId(String(res.categoryId));
        filled.push("category");
      }
      if (paymentMode === "0" && res.paymentMode != null) {
        setPaymentMode(String(res.paymentMode));
        filled.push("paymentMode");
      }
      if (!info && res.info != null) {
        setInfo(res.info);
        filled.push("info");
      }
      const add = (res.tags ?? []).filter((tg) => !withTags.includes(tg));
      if (add.length > 0) {
        setTags([...withTags, ...add]);
        filled.push("tags");
      }
      // What a rule filled under a closed More details is shown, not hidden.
      if (filled.some((f) => place[f] === "more")) setMoreOpen(true);
    } catch {
      // suggestion is best-effort; ignore failures
    }
  };

  // Enter saves and closes; Shift+Enter saves and starts another — each
  // button wears its key. From any plain field, but not from one whose own
  // Enter means something: an open dropdown picking its option, the tags field
  // adding a tag, the quick-entry line sending its text. Editing has no
  // "another", so there Shift+Enter does nothing.
  const onEnter = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const el = e.target as HTMLElement;
    // A wrapping text field (WrapText) swallows Enter itself, so it has
    // already prevented the default; any other field that did is left alone.
    const wrap = el.tagName === "TEXTAREA";
    if (e.defaultPrevented && !wrap) return;
    if ((el.tagName !== "INPUT" && !wrap) || (el as HTMLInputElement).type === "file") return;
    if (el.getAttribute("aria-expanded") === "true") return;
    if (el.closest(".mantine-TagsInput-root")) return;
    e.preventDefault();
    if (!canSave) return;
    if (!e.shiftKey) submit("close");
    else if (!isEditing) submit("new");
  };

  // A pick list that is not searched (Account, Status, Payment) opens on Enter
  // whether Shift is held or not, so its Shift+Enter is taken on the way down,
  // before the list sees it. Open, the list still picks its option (#1021).
  const onListShiftEnter = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter" || !e.shiftKey) return;
    const el = e.target as HTMLElement;
    if (!el.matches('input[readonly][aria-haspopup="listbox"][aria-expanded="false"]')) return;
    onEnter(e);
    if (e.defaultPrevented) e.stopPropagation();
  };

  // Picking a payee fills an empty category with the payee's default, and
  // replaces one that the previous payee filled and nobody changed since.
  const pickPayee = (v: string | null) => {
    setPayeeId(v);
    if (!v) setFromPayee(null);
    if (!v || v === payeeId) return;
    let cat = categoryId;
    if (!isSplit && (categoryId === null || categoryId === fromPayee)) {
      const p = payeesQuery.data?.find((x) => String(x.id) === v);
      const def = p?.defaultCategoryId != null ? String(p.defaultCategoryId) : null;
      if (def !== null || categoryId !== null) {
        cat = def;
        setCategoryId(def);
        setFromPayee(def);
      }
    }
    void runSuggest({ payee: v, category: cat });
  };

  // What the payee cost last time, on a new entry: a figure to reuse, never
  // filled in by itself. Hidden when the latest is in another currency.
  const today = todayCivil();
  const lastQuery = useQuery({
    queryKey: ["payeeLast", walletId, payeeId, today],
    queryFn: () => getPayeeLast(walletId, Number(payeeId), today),
    enabled: opened && !isEditing && !isTransfer && !!payeeId,
  });
  const last = lastQuery.data?.last;
  const lastShown =
    !isEditing && !isTransfer && !!payeeId && last && last.currencyCode === current.currencyCode;
  const lastFigure = last ? formatMinor(Math.abs(last.amount), accountFormat(current)) : "";

  // Closed, More details names what is under it for this reader (#819).
  const moreList = [
    ...ENTRY_FIELDS.filter(
      (f) => place[f.id] === "more" && (f.id !== "vehicle" || vehicleOptions.length > 0),
    ).map((f) => t(`transactions.moreList.${f.id}`)),
    t("transactions.moreList.split"),
  ].join(", ");
  const transferMoreList = [
    t("transactions.moreList.memo"),
    ...(place.tags === "more" ? [t("transactions.moreList.tags")] : []),
  ].join(", ");

  // Every movable field, drawn wherever the reader's layout puts it. The
  // vehicle is null in a wallet without vehicles, and then not drawn at all.
  const fieldEl: Record<EntryField, ReactNode> = {
    date: (
      <TextInput
        type="date"
        label={t("transactions.date")}
        value={date}
        onChange={(e) => setDate(e.currentTarget.value)}
      />
    ),
    // The account an entry lands in. It starts on the register the sheet was
    // opened from; an existing row keeps its own — moving a transaction between
    // accounts is not what editing it means.
    account: (
      <Select
        label={t("transactions.account")}
        data={accountOptions}
        value={accountId}
        onChange={(v) => v && setAccountId(v)}
        allowDeselect={false}
        disabled={!!editing}
      />
    ),
    memo: (
      <WrapText
        label={t("transactions.memo")}
        value={memo}
        onChange={setMemo}
        onBlur={() => void runSuggest()}
      />
    ),
    paymentMode: (
      <Select
        label={t("transactions.paymentMode")}
        data={PAYMENT_MODES.map((m) => ({ value: String(m), label: t(`paymentModes.${m}`) }))}
        value={paymentMode}
        onChange={(v) => v && setPaymentMode(v)}
        allowDeselect={false}
      />
    ),
    category: (
      <div>
        <CreatableSelect
          pickTop
          label={
            fromPayee !== null && categoryId === fromPayee && !isSplit ? (
              <>
                {t("transactions.category")}
                <span className="cb-from-payee">{t("transactions.fromPayee")}</span>
              </>
            ) : (
              t("transactions.category")
            )
          }
          data={categoryOptions}
          names={categoryNames}
          createLabel={(name) => t("transactions.createCategory", { name })}
          onCreate={addCategory}
          loading={categoriesQuery.isPending}
          value={isSplit ? null : categoryId}
          onChange={(v) => {
            setCategoryId(v);
            // Picked by hand, it no longer comes from the payee.
            setFromPayee(null);
          }}
          placeholder={isSplit ? t("transactions.split") : undefined}
          disabled={isSplit}
          clearable
        />
        {aiSuggest && !isSplit && (
          <Button
            variant="subtle"
            size="compact-xs"
            mt={4}
            leftSection={<IconSparkles size={14} />}
            loading={suggest.isPending}
            disabled={!payeeName}
            onClick={() => suggest.mutate()}
          >
            {t("ai.suggestCategory")}
          </Button>
        )}
      </div>
    ),
    status: <StatusPicker label={t("transactions.status")} value={status} onChange={setStatus} />,
    payee: (
      <CreatableSelect
        ref={payeeRef}
        pickTop
        data-autofocus={payeeFirst || undefined}
        // It takes the focus as the sheet opens: the list opens on typing or a
        // click, so Escape still closes the sheet at once.
        openOnFocus={false}
        label={t("transactions.payee")}
        data={payeeOptions}
        names={payeeNames}
        createLabel={(name) => t("transactions.addPayee", { name })}
        onCreate={addPayee}
        loading={payeesQuery.isPending}
        value={payeeId}
        onChange={pickPayee}
        clearable
      />
    ),
    info: <WrapText label={t("transactions.info")} value={info} onChange={setInfo} />,
    vehicle:
      vehicleOptions.length > 0 ? (
        <Select
          label={t("transactions.vehicle")}
          data={vehicleOptions}
          value={vehicleId}
          onChange={setVehicleId}
          clearable
          searchable
        />
      ) : null,
    tags: (
      <TagsInput
        label={t("transactions.tags")}
        data={tagsQuery.data ?? []}
        value={tags}
        onChange={(v) => {
          setTags(v);
          if (v.length > tags.length) void runSuggest({ tags: v });
        }}
      />
    ),
  };
  const fieldRows = (p: Placement) =>
    packRows(
      (Object.keys(fieldEl) as EntryField[]).filter(
        (id) => place[id] === p && fieldEl[id] && !(id === "payee" && payeeFirst),
      ),
    ).map((row) =>
      row.length === 1 ? (
        <Fragment key={row[0]}>{fieldEl[row[0]]}</Fragment>
      ) : (
        <Group key={row.join()} grow gap={ENTRY_SHEET.pairGap} align="flex-start" wrap="nowrap">
          {row.map((id) => (
            <Fragment key={id}>{fieldEl[id]}</Fragment>
          ))}
        </Group>
      ),
    );

  return (
    // A sheet rather than a modal: entering a transaction is work you do beside
    // the ledger, not instead of it. The rows and the running balance stay
    // visible while you type — the overlay is the board's 4% wash, not a
    // blackout — and "save and add another" does not blank the page between
    // entries. Modals are kept for decisions you cannot undo. On a phone the
    // same sheet comes up from the bottom, as the board's note says, with no
    // other change.
    //
    // Built to the Entering and deciding board (#469): 396px, the amount large,
    // the fields around it, and a foot with two actions. Which fields sit in
    // the base and which under "More details" is the reader's choice; by
    // default the base is F1 of #817: Payee, the amount, Category · Date,
    // Account · Status, which is where it departs from the board.
    <Drawer.Root
      opened={opened}
      onClose={requestClose}
      closeOnEscape={!asking}
      position={phone ? "bottom" : "right"}
      size={phone ? "92%" : ENTRY_SHEET.width}
      classNames={{ content: "txnFormContent cb-entry", body: "txnFormInner" }}
    >
      <Drawer.Overlay backgroundOpacity={ENTRY_SHEET.overlay} color="#12161d" />
      <Drawer.Content>
        <Drawer.Header>
          <Drawer.Title>
            {editingTransferId != null
              ? t("transfers.editTitle")
              : editing
                ? t("transactions.editTitle")
                : t("transactions.addTitle")}
          </Drawer.Title>
          <Group gap={4} wrap="nowrap">
            <Menu position="bottom-end" withinPortal>
              <Menu.Target>
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size={ENTRY_SHEET.headerButton}
                  aria-label={t("templates.title")}
                >
                  <IconDots size={18} />
                </ActionIcon>
              </Menu.Target>
              {/* On a touch screen the menu takes the focus, not its search: that
                  would bring the keyboard up before anyone wants to type. */}
              <Menu.Dropdown {...(touch && { "data-autofocus": true })}>
                {!isEditing && templates.length > 0 && (
                  <>
                    <Menu.Label>{t("templates.apply")}</Menu.Label>
                    <Menu.Search
                      leftSection={<IconSearch size={15} />}
                      placeholder={t("templates.find")}
                      aria-label={t("templates.find")}
                      data-autofocus={!touch || undefined}
                      value={templateSearch}
                      onChange={(e) => setTemplateSearch(e.currentTarget.value)}
                    />
                    {/* The list scrolls by itself, so what is below it stays on
                        the screen; 260px is room for that and the header (#1076). */}
                    <ScrollArea.Autosize mah="min(320px, calc(100dvh - 260px))" type="auto">
                      {foundTemplates.map((tpl) => (
                        <Menu.Item key={tpl.id} onClick={() => applyTemplate(String(tpl.id))}>
                          {tpl.name}
                        </Menu.Item>
                      ))}
                      <div role="status">
                        {foundTemplates.length === 0 && (
                          <Text size="sm" c="dimmed" px="sm" py={6}>
                            {t("templates.noMatch")}
                          </Text>
                        )}
                      </div>
                    </ScrollArea.Autosize>
                    <Menu.Divider />
                  </>
                )}
                <Menu.Item
                  leftSection={<IconDeviceFloppy size={15} />}
                  disabled={
                    isTransfer
                      ? figures.fromMinor <= 0 || !toId || toId === accountId
                      : splitMismatch || (totalMinor === 0 && !isSplit)
                  }
                  onClick={() => {
                    const name = window.prompt(t("templates.namePrompt"));
                    if (name && name.trim()) saveTemplate.mutate(name.trim());
                  }}
                >
                  {t("templates.saveAs")}
                </Menu.Item>
                <Menu.Divider />
                <Menu.Item
                  leftSection={<IconAdjustments size={15} />}
                  onClick={() => void customise()}
                >
                  {t("transactions.customiseFields")}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
            <Drawer.CloseButton aria-label={t("common.close")} />
          </Group>
        </Drawer.Header>
        <Drawer.Body>
          <Stack
            gap={ENTRY_SHEET.gap}
            mih="100%"
            onKeyDownCapture={onListShiftEnter}
            onKeyDown={onEnter}
          >
            {/* Natural-language quick entry (only when AI is enabled). */}
            {aiEntry && !isEditing && !isTransfer && (
              <TextInput
                label={t("ai.quickEntry")}
                placeholder={t("ai.quickEntryPlaceholder")}
                value={quickText}
                description={sharedText ? t("ai.fromShared") : undefined}
                onChange={(e) => setQuickText(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (quickText.trim()) parse.mutate(quickText);
                  }
                }}
                rightSection={
                  <ActionIcon
                    variant="subtle"
                    aria-label={t("ai.quickEntry")}
                    loading={parse.isPending}
                    disabled={!quickText.trim()}
                    onClick={() => parse.mutate(quickText)}
                  >
                    <IconSparkles size={16} />
                  </ActionIcon>
                }
              />
            )}

            {aiReceipts && !isEditing && !isTransfer && (
              <ReceiptScan
                walletId={walletId}
                photo={receipt}
                onPhoto={setReceipt}
                attach={attachReceipt}
                onAttach={setAttachReceipt}
                onRead={(e) => applyEntry(e, t("ai.receipt.unreadable"))}
                onError={(err) =>
                  notifications.show({
                    position: toastAt,
                    color: "red",
                    message: <ErrorMessage error={err} />,
                  })
                }
              />
            )}

            {sharedText && !aiEntry && (
              <SharedText text={sharedText} onClose={() => setSharedText("")} />
            )}

            <EntryKindSwitch
              value={kind}
              onChange={pickKind}
              disabled={
                editing ? ["transfer"] : editingTransferId != null ? ["expense", "income"] : []
              }
            />

            {isTransfer && (
              <TransferAccounts
                options={accountOptions}
                fromId={accountId}
                toId={toId}
                onFrom={setAccountId}
                onTo={setToId}
                onSwap={swapAccounts}
                locked={editingTransferId != null}
                error={accountId === toId ? t("transfers.sameAccount") : undefined}
              />
            )}

            {payeeFirst && !isTransfer && fieldEl.payee}

            {/* The amount is large: it is the one field every transaction has,
                and the one a reader checks before saving. Its sign is a switch
                inside it rather than a field of its own — typing + or − in
                front of the figure flips it too. Under it, what the payee cost
                last time, with a button to reuse that figure. */}
            <TextInput
              ref={amountRef}
              className="cb-amount"
              data-autofocus={!payeeFirst || isTransfer || undefined}
              label={crossCurrency ? t("transfers.fromAmount") : t("transactions.amount")}
              inputWrapperOrder={["label", "input", "description", "error"]}
              description={
                lastShown && last ? (
                  <>
                    {t("transactions.lastTime", {
                      amount: lastFigure,
                      date: formatDate(last.date),
                    })}
                    {" · "}
                    <Anchor
                      component="button"
                      type="button"
                      className="cb-use-last"
                      fz="inherit"
                      fw={500}
                      onClick={() => setAmount(minorToInput(Math.abs(last.amount), fd, dc))}
                    >
                      {t("transactions.useAmount", { amount: lastFigure })}
                    </Anchor>
                  </>
                ) : undefined
              }
              value={amount}
              onChange={(e) => onAmount(e.currentTarget.value)}
              inputMode="decimal"
              leftSectionWidth={ENTRY_SHEET.sign.section}
              leftSectionPointerEvents="all"
              leftSection={
                <span
                  className="cb-amount-sign"
                  aria-hidden
                  style={{
                    color: isTransfer
                      ? undefined
                      : direction === "expense"
                        ? "var(--cb-negative)"
                        : "var(--cb-positive)",
                  }}
                >
                  {isTransfer ? "⇄" : direction === "expense" ? "−" : "+"}
                </span>
              }
              rightSection={<Text size="xs">{current.currencyCode}</Text>}
            />
            {crossCurrency && (
              <TextInput
                label={t("transfers.toAmount")}
                value={toAmount}
                onChange={(e) => setToAmount(e.currentTarget.value)}
                inputMode="decimal"
                rightSection={<Text size="xs">{figures.toAccount?.currencyCode}</Text>}
              />
            )}
            {!isTransfer && duplicates.length > 0 && (
              <Alert color="yellow">
                {t("transactions.duplicateWarning", { count: duplicates.length })}
              </Alert>
            )}
            {isTransfer ? (
              <>
                <Group grow gap={ENTRY_SHEET.pairGap} align="flex-start" wrap="nowrap">
                  {fieldEl.date}
                  {fieldEl.status}
                </Group>
                {place.tags === "base" && fieldEl.tags}
              </>
            ) : (
              fieldRows("base")
            )}

            {/* Everything else, one click away. Closed on a new entry; open on
                its own when the row being edited has any of it filled, so
                nothing already there is hidden from the person changing it.
                Which fields sit here is the reader's choice, in Settings. */}
            <Button
              variant="subtle"
              color="gray"
              fullWidth
              justify="space-between"
              aria-expanded={moreOpen}
              rightSection={
                <IconChevronDown
                  size={16}
                  className="cb-more-chevron"
                  style={{ transform: moreOpen ? "rotate(180deg)" : undefined }}
                />
              }
              onClick={() => setMoreOpen((v) => !v)}
            >
              {t("transactions.moreDetails")}
              {!moreOpen && (
                <Text component="span" className="cb-more-list" c="dimmed" fz="sm" fw={400}>
                  {isTransfer ? transferMoreList : moreList}
                </Text>
              )}
            </Button>
            <Collapse expanded={moreOpen}>
              <Stack gap={ENTRY_SHEET.gap}>
                {isTransfer && (
                  <WrapText label={t("transactions.memo")} value={memo} onChange={setMemo} />
                )}
                {isTransfer && place.tags === "more" && fieldEl.tags}
                {!isTransfer && fieldRows("more")}
                {!isTransfer && (
                  <Switch
                    label={t("transactions.splitToggle")}
                    checked={isSplit}
                    onChange={(e) => setIsSplit(e.currentTarget.checked)}
                  />
                )}
                {!isTransfer && isSplit && (
                  <Stack gap="xs">
                    {splits.map((s, i) => (
                      <Group key={i} gap={ENTRY_SHEET.pairGap} wrap="nowrap">
                        <CreatableSelect
                          pickTop
                          placeholder={t("transactions.category")}
                          aria-label={t("transactions.category")}
                          data={categoryOptions}
                          names={categoryNames}
                          createLabel={(name) => t("transactions.createCategory", { name })}
                          onCreate={addCategory}
                          loading={categoriesQuery.isPending}
                          value={s.categoryId}
                          onChange={(v) =>
                            setSplits((arr) =>
                              arr.map((x, j) => (j === i ? { ...x, categoryId: v } : x)),
                            )
                          }
                          style={{ flex: 1, minWidth: 0 }}
                        />
                        <TextInput
                          placeholder={t("transactions.amount")}
                          aria-label={t("transactions.amount")}
                          value={s.amount}
                          onChange={(e) => {
                            // Read now: React clears currentTarget before a queued update runs.
                            const amount = e.currentTarget.value;
                            setSplits((arr) => arr.map((x, j) => (j === i ? { ...x, amount } : x)));
                          }}
                          w={110}
                        />
                        <ActionIcon
                          variant="subtle"
                          color="red"
                          aria-label={t("transactions.removeSplit")}
                          onClick={() => setSplits((arr) => arr.filter((_, j) => j !== i))}
                        >
                          <IconTrash size={16} />
                        </ActionIcon>
                      </Group>
                    ))}
                    <Group justify="space-between">
                      <Button
                        size="xs"
                        variant="default"
                        onClick={() =>
                          setSplits((arr) => [...arr, { categoryId: null, amount: "" }])
                        }
                      >
                        {t("transactions.addSplit")}
                      </Button>
                      {splitMismatch && (
                        <Text size="sm" c={errorColor}>
                          {t("transactions.splitMismatch")} (
                          <NumberFormatter
                            value={splitSumMinor / Math.pow(10, fd)}
                            decimalScale={fd}
                          />{" "}
                          /{" "}
                          <NumberFormatter
                            value={totalMinor / Math.pow(10, fd)}
                            decimalScale={fd}
                          />
                          )
                        </Text>
                      )}
                    </Group>
                  </Stack>
                )}
                {editing && !isTransfer && !__DEMO__ && (
                  <AttachmentsField walletId={walletId} transactionId={editing.id} />
                )}
              </Stack>
            </Collapse>

            {/* The foot: the two actions, each with its key. "Save and add
                another" keeps the date — a run of entries is usually one
                receipt, one day — and, with the box on its left ticked, every
                other field too, for a run of similar ones. The box is a
                toggle joined to the button rather than a checkbox inside it:
                a control inside a button is one a click cannot tell apart. */}
            <Group justify="flex-end" mt="auto" pt={ENTRY_SHEET.footTop} className="cb-entry-foot">
              <Group gap={ENTRY_SHEET.footButtonsGap} wrap="nowrap">
                {!isEditing && (
                  <Button.Group>
                    <Tooltip label={t("transactions.keepFields")} openDelay={300}>
                      <Button
                        variant="default"
                        className="cb-keep-toggle"
                        aria-label={t("transactions.keepFields")}
                        aria-pressed={keepFields}
                        onClick={() => setKeepFields((v) => !v)}
                      >
                        {keepFields ? (
                          <IconSquareCheck size={17} color="var(--mantine-primary-color-filled)" />
                        ) : (
                          <IconSquare size={17} />
                        )}
                      </Button>
                    </Tooltip>
                    <Button
                      variant="default"
                      onClick={() => submit("new")}
                      loading={save.isPending && savingMode === "new"}
                      disabled={!canSave}
                      aria-keyshortcuts="Shift+Enter"
                    >
                      {t(
                        keepFields ? "transactions.saveAndKeep" : "transactions.saveAndAddAnother",
                      )}
                      <Keys keys="⇧↵" />
                    </Button>
                  </Button.Group>
                )}
                <Button
                  onClick={() => submit("close")}
                  loading={save.isPending && savingMode === "close"}
                  disabled={!canSave}
                  aria-keyshortcuts="Enter"
                >
                  {t("transactions.save")}
                  <Keys keys="↵" />
                </Button>
              </Group>
            </Group>
            <Text
              role="status"
              aria-live="polite"
              style={{
                position: "absolute",
                width: 1,
                height: 1,
                overflow: "hidden",
                clip: "rect(0 0 0 0)",
              }}
            >
              {savedMsg}
            </Text>
          </Stack>
        </Drawer.Body>
      </Drawer.Content>
    </Drawer.Root>
  );
}

/**
 * A button's keyboard shortcut, drawn inside it. Hidden from assistive tech —
 * the button's aria-keyshortcuts says it, and its name stays just its label —
 * and hidden on a touch screen, which has no Enter to press.
 */
function Keys({ keys }: { keys: string }) {
  return (
    <span className="cb-keys" aria-hidden>
      {keys}
    </span>
  );
}

/**
 * The values a freshly opened form holds: the transaction being edited, the row
 * being duplicated, or the blank defaults for a new entry.
 *
 * It is one function because the values are needed twice — to seed the fields
 * and to remember what they were, for the unsaved-edits guard — and two copies
 * of this list drift. A new transaction pre-fills the account's default payment
 * mode; editing keeps the stored one (a picked payee's default still overrides).
 * A new entry, and a duplicate, start from the reader's default date and status.
 */
// The discard guard compares the fields in one fixed order, so a baseline built
// from initialValues and a snapshot of the live fields agree when nothing moved.
const FINGERPRINT_KEYS = [
  "date",
  "direction",
  "amount",
  "paymentMode",
  "status",
  "payeeId",
  "categoryId",
  "vehicleId",
  "memo",
  "info",
  "tags",
  "isSplit",
  "splits",
  "accountId",
  "isTransfer",
  "toId",
  "toAmount",
] as const satisfies readonly (keyof EntryValues)[];

function fingerprint(v: Pick<EntryValues, (typeof FINGERPRINT_KEYS)[number]>): string {
  return JSON.stringify(FINGERPRINT_KEYS.map((k) => v[k]));
}

/**
 * A split line's amount as its field shows it, and as saving reads it back: no
 * sign when it goes the way of the total, a minus when it goes the other way.
 */
function splitLineInput(amount: number, total: number, fd: number, dc: string): string {
  return minorToInput(total < 0 ? -amount : amount, fd, dc);
}

function initialValues(
  editing: Transaction | null,
  duplicate: Transaction | null | undefined,
  account: Account,
  fd: number,
  dc: string,
  startDate: string,
  startStatus: number,
  transfer = false,
): EntryValues {
  const e = editing ?? duplicate ?? null;
  return {
    accountId: String(account.id),
    isTransfer: transfer,
    toId: null,
    toAmount: "",
    date: e?.date ?? startDate,
    direction: (e?.amount ?? -1) < 0 ? "expense" : "income",
    amount: e ? minorToInput(Math.abs(e.amount), fd, dc) : "",
    paymentMode: String(e?.paymentMode ?? account.defaultPaymentMode),
    status: String(editing ? editing.status : startStatus),
    payeeId: e?.payeeId ? String(e.payeeId) : null,
    categoryId: e?.categoryId ? String(e.categoryId) : null,
    vehicleId: e?.vehicleId ? String(e.vehicleId) : null,
    memo: e?.memo ?? "",
    info: e?.info ?? "",
    tags: e?.tags ?? [],
    isSplit: e?.isSplit ?? false,
    splits:
      e?.splits?.map((s) => ({
        categoryId: s.categoryId ? String(s.categoryId) : null,
        amount: splitLineInput(s.amount, e.amount, fd, dc),
        memo: s.memo,
      })) ?? [],
  };
}

/** A split line as edited. Its note has no field; it is kept for the save. */
interface SplitLine {
  categoryId: string | null;
  amount: string;
  memo?: string;
}

/** What the sheet's fields hold, in one object: seeded, reset, compared. */
interface EntryValues {
  accountId: string;
  isTransfer: boolean;
  toId: string | null;
  toAmount: string;
  date: string;
  direction: "expense" | "income";
  amount: string;
  paymentMode: string;
  status: string;
  payeeId: string | null;
  categoryId: string | null;
  vehicleId: string | null;
  memo: string;
  info: string;
  tags: string[];
  isSplit: boolean;
  splits: SplitLine[];
}

/**
 * Whether anything under More details holds a value, which decides whether it
 * opens with the sheet. The date and the account always hold one, so they never
 * count; the payment mode counts when it differs from the account's default.
 * The split is always under More details.
 */
function hasDetails(
  v: EntryValues,
  place: Record<EntryField, Placement>,
  defaultPaymentMode: number,
) {
  const filled: Record<EntryField, boolean> = {
    date: false,
    account: false,
    memo: v.memo !== "",
    paymentMode: v.paymentMode !== String(defaultPaymentMode),
    category: v.categoryId !== null,
    status: v.status !== "0",
    payee: v.payeeId !== null,
    info: v.info !== "",
    vehicle: v.vehicleId !== null,
    tags: v.tags.length > 0,
  };
  return (
    v.isSplit || (Object.keys(filled) as EntryField[]).some((f) => place[f] === "more" && filled[f])
  );
}
