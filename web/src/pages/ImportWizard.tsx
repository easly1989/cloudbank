import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  FileInput,
  Group,
  Loader,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Stepper,
  Switch,
  Table,
  TagsInput,
  Text,
  TextInput,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import { IconAlertTriangle, IconFileImport } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";

import {
  AI_SETTINGS_KEY,
  commitImport,
  forgetCSVMapping,
  getAISettings,
  listAccounts,
  listAssignments,
  listCategories,
  listImportPlugins,
  listTags,
  previewCSV,
  previewCAMT,
  previewOFX,
  previewPlugin,
  previewQIF,
  proposeCSVMapping,
  rememberCSVMapping,
  type Account,
  type CSVDateFormat,
  type CSVMapping,
  type CSVPreview,
  type CSVProposal,
  type CSVPreviewRow,
} from "../api/client";
import { useAskPastLimit } from "../components/aiLimit";
import { aiFeatureOn } from "../components/proposalData";
import { useDateFormat } from "../dates";
import { formatMinor } from "../money";
import { notifyError } from "../notifyError";
import { rowClick, rowMouseDown } from "../rowSelect";
import { useWallet } from "../wallet/WalletProvider";
import { ErrorMessage } from "../components/ErrorMessage";
import { CsvProposalBox, ImportColumns, RememberedBar } from "./ImportColumns";
import reg from "./RegisterPhone.module.css";

type Format = "homebank" | "generic" | "qif" | "ofx" | "camt" | "plugin";
type Phase = "source" | "map" | "review" | "done";

// Read a (binary) file as base64 for plugin uploads.
function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function ImportWizard({
  onFileReady,
}: {
  /** Whether the file field is there to pick a file in: the phone bar's
      Choose a file (#925) is only then. */
  onFileReady?: (ready: boolean) => void;
} = {}) {
  const { t, i18n } = useTranslation();
  const { currentWallet } = useWallet();
  const navigate = useNavigate();
  const phone = useMediaQuery("(max-width: 47.99em)") ?? false;
  const walletId = currentWallet?.id ?? 0;

  const accountsQuery = useQuery({
    queryKey: ["accounts", walletId],
    queryFn: () => listAccounts(walletId),
    enabled: walletId > 0,
  });
  const accounts = useMemo(() => accountsQuery.data ?? [], [accountsQuery.data]);

  const pluginsQuery = useQuery({
    queryKey: ["importPlugins", walletId],
    queryFn: () => listImportPlugins(walletId),
    enabled: walletId > 0,
  });
  const plugins = pluginsQuery.data?.plugins ?? [];

  // Categories + tags for the inline quick-edit in the review step.
  const categoriesQuery = useQuery({
    queryKey: ["categories", walletId],
    queryFn: () => listCategories(walletId),
    enabled: walletId > 0,
  });
  const categoryOptions = useMemo(() => {
    const cats = categoriesQuery.data ?? [];
    return cats.map((c) => ({
      value: c.parentId ? `${cats.find((p) => p.id === c.parentId)?.name ?? ""}:${c.name}` : c.name,
      label: c.parentId
        ? `${cats.find((p) => p.id === c.parentId)?.name ?? ""} › ${c.name}`
        : c.name,
    }));
  }, [categoriesQuery.data]);
  const tagsQuery = useQuery({
    queryKey: ["tags", walletId],
    queryFn: () => listTags(walletId),
    enabled: walletId > 0,
  });

  const [phase, setPhase] = useState<Phase>("source");
  const [format, setFormat] = useState<Format>("homebank");
  const [pluginId, setPluginId] = useState<string | null>(null);
  const [content, setContent] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [delimiter, setDelimiter] = useState(",");
  const [hasHeader, setHasHeader] = useState(true);
  const [dateFormat, setDateFormat] = useState<CSVDateFormat>("");
  const [decimalChar, setDecimalChar] = useState(".");
  const [invertAmount, setInvertAmount] = useState(false);
  const [columns, setColumns] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Record<string, number>>({});
  // The map step's first row, the AI's reading of the file and the mapping the
  // wallet remembers for its columns (#709).
  const [sample, setSample] = useState<string[]>([]);
  const [proposed, setProposed] = useState<(CSVProposal & { madeOn: string }) | null>(null);
  const [remembered, setRemembered] = useState<CSVMapping | null>(null);
  const [remember, setRemember] = useState(true);
  const [rows, setRows] = useState<CSVPreviewRow[]>([]);
  // The row last picked by a Ctrl/Shift click, by position (rows have no id).
  const rowAnchor = useRef<number | null>(null);
  // An errored row cannot be imported, and one already imported is left alone.
  const pickable = (r: CSVPreviewRow) => !r.error && r.match !== "imported";
  const [applyRules, setApplyRules] = useState(false);
  const [created, setCreated] = useState(0);
  const [updated, setUpdated] = useState(0);
  const [error, setError] = useState<unknown>(null);

  const showMapping = format === "generic";
  const aiSettings = useQuery({ queryKey: AI_SETTINGS_KEY, queryFn: getAISettings });
  const aiOn = aiFeatureOn(aiSettings.data, walletId, "import");
  const askPastLimit = useAskPastLimit();
  const read = (m: CSVMapping | CSVProposal) => {
    setMapping(m.mapping);
    if (m.dateFormat) setDateFormat(m.dateFormat);
    setDecimalChar(m.decimalChar);
    setInvertAmount(m.invertAmount);
  };
  const qc = useQueryClient();
  const propose = useMutation({
    mutationFn: () =>
      askPastLimit((ok) => proposeCSVMapping(walletId, { content, delimiter, hasHeader }, ok)),
    onSuccess: (res) => {
      if (!res) return;
      read(res);
      setProposed({
        ...res,
        madeOn: new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "long" }).format(
          new Date(),
        ),
      });
    },
    onError: notifyError,
  });
  const forget = useMutation({
    mutationFn: (id: number) => forgetCSVMapping(walletId, id),
    onSuccess: () => {
      setRemembered(null);
      notifications.show({ message: t("importCsv.forgotten"), autoClose: 1600 });
    },
    onError: notifyError,
  });

  const account = useMemo<Account | undefined>(
    () => accounts.find((a) => String(a.id) === accountId),
    [accounts, accountId],
  );
  const selectedPlugin = plugins.find((p) => p.id === pluginId);
  const fileAccept =
    format === "plugin"
      ? (selectedPlugin?.accept.join(",") ?? ".xlsx")
      : ".csv,.qif,.ofx,.qfx,.xml,text/csv,text/plain,application/x-ofx,application/xml,text/xml";

  const cellDate = useDateFormat();
  const fmtAmount = (minor: number) =>
    account
      ? formatMinor(minor, {
          fracDigits: account.currencyFracDigits,
          decimalChar: account.currencyDecimalChar,
          groupChar: account.currencyGroupChar,
          symbol: account.currencySymbol,
          symbolPrefix: account.currencySymbolPrefix,
        })
      : String(minor);

  // runPreview dispatches to the format-specific preview endpoint.
  const runPreview = (opts: { withMapping: boolean; rules: boolean }): Promise<CSVPreview> => {
    const acc = Number(accountId);
    if (format === "plugin") {
      return previewPlugin(walletId, {
        pluginId: pluginId ?? "",
        accountId: acc,
        content,
        applyRules: opts.rules,
      });
    }
    if (format === "qif") {
      return previewQIF(walletId, { accountId: acc, content, dateFormat, applyRules: opts.rules });
    }
    if (format === "ofx") {
      return previewOFX(walletId, { accountId: acc, content, applyRules: opts.rules });
    }
    if (format === "camt") {
      return previewCAMT(walletId, { accountId: acc, content, applyRules: opts.rules });
    }
    return previewCSV(walletId, {
      accountId: acc,
      content,
      dialect: format === "generic" ? "generic" : "homebank",
      delimiter: format === "generic" ? delimiter : undefined,
      hasHeader: format === "generic" ? hasHeader : undefined,
      dateFormat,
      decimalChar: format === "generic" ? decimalChar : undefined,
      mapping: opts.withMapping ? mapping : undefined,
      invertAmount: format === "generic" ? invertAmount : undefined,
      applyRules: opts.rules,
    });
  };

  const preview = useMutation({
    mutationFn: runPreview,
    onError: (err: unknown) => setError(err),
  });

  const commit = useMutation({
    mutationFn: () => {
      const keep = rows
        .filter((r) => r.include && !r.error)
        .map((r) => ({
          date: r.date,
          amount: r.amount,
          paymentMode: r.paymentMode,
          info: r.info,
          payee: r.payee,
          memo: r.memo,
          category: r.category,
          tags: r.tags ?? [],
          status: r.status,
          importRef: r.importRef,
          updateId: r.match === "update" ? r.matchId : undefined,
        }));
      return commitImport(walletId, Number(accountId), keep);
    },
    onSuccess: (res) => {
      // The mapping that worked, for the next file with these columns.
      if (showMapping && hasHeader && remember)
        rememberCSVMapping(walletId, columns, {
          mapping,
          dateFormat,
          decimalChar,
          invertAmount,
        }).catch(notifyError);
      // What the imported rows change: queries are fresh for 30 s
      // (queryClient.ts), so a page opened right after must not reuse them.
      for (const root of ["register", "accounts", "dashboard", "review"])
        void qc.invalidateQueries({ queryKey: [root, walletId] });
      setCreated(res.created);
      setUpdated(res.updated ?? 0);
      setPhase("done");
    },
    onError: (err: unknown) => setError(err),
  });

  const onPickFile = (file: File | null) => {
    setFileName(file?.name ?? null);
    if (!file) {
      setContent("");
      return;
    }
    // Plugin uploads may be binary (e.g. .xlsx) → send base64; text formats as-is.
    if (format === "plugin") {
      void readAsBase64(file).then(setContent);
    } else {
      void file.text().then(setContent);
    }
  };

  const startFromSource = async () => {
    setError(null);
    if (showMapping) {
      // First pass: detect columns to drive the mapping step.
      const res = await preview.mutateAsync({ withMapping: false, rules: applyRules });
      setColumns(res.columns);
      setSample(res.sample ?? []);
      setProposed(null);
      setRemembered(res.remembered ?? null);
      if (res.remembered) read(res.remembered);
      else {
        setMapping({});
        if (aiOn) propose.mutate();
      }
      setPhase("map");
      return;
    }
    const res = await preview.mutateAsync({ withMapping: false, rules: applyRules });
    setRows(res.rows);
    rowAnchor.current = null; // rows are told apart by position
    setPhase("review");
  };

  const previewToReview = async (rules: boolean) => {
    setError(null);
    const res = await preview.mutateAsync({ withMapping: showMapping, rules });
    setRows(res.rows);
    rowAnchor.current = null; // rows are told apart by position
    setPhase("review");
  };

  const toggleApplyRules = async (next: boolean) => {
    setApplyRules(next);
    await previewToReview(next);
  };

  const toggleRow = (i: number, include: boolean) =>
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, include } : r)));
  const setRowCategory = (i: number, category: string) =>
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, category } : r)));
  const setRowTags = (i: number, tags: string[]) =>
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, tags } : r)));
  // Resolve an ambiguous match: pick a candidate id to merge into, or "" = new.
  const resolveAmbiguous = (i: number, v: string | null) =>
    setRows((rs) =>
      rs.map((r, idx) =>
        idx === i ? { ...r, match: v ? "update" : "ambiguous", matchId: v ? Number(v) : 0 } : r,
      ),
    );

  const reset = () => {
    setPhase("source");
    setContent("");
    setFileName(null);
    setRows([]);
    setColumns([]);
    setMapping({});
    setSample([]);
    setProposed(null);
    setRemembered(null);
    setRemember(true);
    setCreated(0);
    setError(null);
  };

  // Date is always required; the amount can come from a single "amount" column
  // or from separate debit/credit columns.
  const hasAmount =
    mapping.amount !== undefined || mapping.debit !== undefined || mapping.credit !== undefined;
  const mappingValid = mapping.date !== undefined && hasAmount;
  const includeCount = rows.filter((r) => r.include && !r.error).length;
  const stepIndex = { source: 0, map: 1, review: showMapping ? 2 : 1, done: 3 }[phase];

  const fileReady = phase === "source" && !(format === "plugin" && !pluginId);
  useEffect(() => onFileReady?.(fileReady), [fileReady, onFileReady]);

  // A phone (#925, Import of #824) names the steps in a line, and ends the
  // source step with the rules that file what comes in.
  const steps = [
    t("importCsv.steps.source"),
    ...(showMapping ? [t("importCsv.steps.map")] : []),
    t("importCsv.steps.review"),
    t("importCsv.steps.done"),
  ];
  const rulesQuery = useQuery({
    queryKey: ["assignments", walletId],
    queryFn: () => listAssignments(walletId),
    enabled: phone && walletId > 0,
  });
  const importRules = (rulesQuery.data ?? []).filter((r) => r.applyOnImport).length;

  const formats = [
    { label: t("importCsv.format.homebank"), value: "homebank" },
    { label: t("importCsv.format.generic"), value: "generic" },
    { label: t("importCsv.format.qif"), value: "qif" },
    { label: t("importCsv.format.ofx"), value: "ofx" },
    { label: t("importCsv.format.camt"), value: "camt" },
    ...(plugins.length > 0 ? [{ label: t("importCsv.format.bank"), value: "plugin" }] : []),
  ];
  const pickFormat = (v: string | null) => {
    if (!v) return;
    setFormat(v as Format);
    setContent("");
    setFileName(null);
  };
  const dateField = (
    <Select
      label={t("importCsv.dateFormat")}
      data={[
        { value: "", label: t("importCsv.dates.auto") },
        { value: "iso", label: "YYYY-MM-DD" },
        { value: "dmy", label: "DD-MM-YYYY" },
        { value: "mdy", label: "MM-DD-YYYY" },
      ]}
      value={dateFormat}
      onChange={(v) => setDateFormat((v ?? "") as CSVDateFormat)}
      maw={phone ? undefined : 220}
    />
  );
  const delimiterField = (
    <TextInput
      label={t("importCsv.delimiter")}
      value={delimiter}
      onChange={(e) => setDelimiter(e.currentTarget.value.slice(0, 1))}
      maxLength={1}
      w={phone ? undefined : 80}
    />
  );
  const decimalField = (
    <Select
      label={t("importCsv.decimal")}
      data={[
        { value: ".", label: "1234.56" },
        { value: ",", label: "1234,56" },
      ]}
      value={decimalChar}
      onChange={(v) => setDecimalChar(v ?? ".")}
    />
  );
  const headerSwitch = (
    <Switch
      label={t("importCsv.hasHeader")}
      checked={hasHeader}
      onChange={(e) => setHasHeader(e.currentTarget.checked)}
      mt={phone ? undefined : "lg"}
    />
  );

  // A row's fields and marks in the review step, the table's and the phone's.
  const categoryField = (r: CSVPreviewRow, i: number) => (
    <Select
      aria-label={t("importCsv.fields.category")}
      placeholder={phone ? t("importCsv.fields.category") : undefined}
      data={categoryOptions}
      value={r.category || null}
      onChange={(v) => setRowCategory(i, v ?? "")}
      disabled={!r.include || !!r.error}
      size={phone ? "sm" : "xs"}
      searchable
      clearable
      comboboxProps={{ withinPortal: true }}
    />
  );
  const tagsField = (r: CSVPreviewRow, i: number) => (
    <TagsInput
      aria-label={t("importCsv.fields.tags")}
      placeholder={phone ? t("importCsv.fields.tags") : undefined}
      data={tagsQuery.data ?? []}
      // TagsInput maps over its value, and a null here
      // (rows without tags used to arrive that way) took
      // the whole page down.
      value={r.tags ?? []}
      onChange={(v) => setRowTags(i, v)}
      disabled={!r.include || !!r.error}
      size={phone ? "sm" : "xs"}
      maxTags={6}
    />
  );
  const hasMarks = (r: CSVPreviewRow) =>
    r.match === "update" ||
    r.match === "imported" ||
    !!r.candidates?.length ||
    r.duplicate ||
    r.ruleApplied ||
    !!r.error;
  const marks = (r: CSVPreviewRow, i: number) => (
    <Group gap={4}>
      {r.match === "update" && !r.candidates?.length && (
        <Badge color="teal" size="sm">
          {t("importCsv.merge")}
        </Badge>
      )}
      {r.candidates && r.candidates.length > 0 && (
        <Select
          aria-label={t("importCsv.mergeInto")}
          placeholder={t("importCsv.mergeInto")}
          data={[
            { value: "", label: t("importCsv.keepNew") },
            ...r.candidates.map((c) => ({
              value: String(c.id),
              label: `${c.date} · ${c.memo}`.slice(0, 42),
            })),
          ]}
          value={r.match === "update" ? String(r.matchId) : ""}
          onChange={(v) => resolveAmbiguous(i, v)}
          comboboxProps={{ withinPortal: true }}
          size="xs"
          w={phone ? "100%" : 210}
        />
      )}
      {r.match === "imported" && (
        <Badge color="gray" size="sm" variant="dot">
          {t("importCsv.alreadyImported")}
        </Badge>
      )}
      {r.duplicate && r.match !== "imported" && (
        <Badge color="yellow" size="sm" variant="dot">
          {t("importCsv.duplicate")}
        </Badge>
      )}
      {r.ruleApplied && (
        <Badge color="blue" size="sm" variant="dot">
          {t("importCsv.rule")}
        </Badge>
      )}
      {r.error && (
        <Badge color="red" size="sm" variant="dot">
          {r.error}
        </Badge>
      )}
    </Group>
  );

  return (
    <Stack>
      {phone ? (
        <Text fz={13} c="dimmed" data-testid="import-steps">
          {steps.map((label, i) => (
            <span key={label}>
              {i > 0 && " · "}
              {i === Math.min(stepIndex, steps.length - 1) ? (
                <Text span inherit fw={600} c="var(--mantine-color-text)" aria-current="step">
                  {i + 1} {label}
                </Text>
              ) : (
                `${i + 1} ${label}`
              )}
            </span>
          ))}
        </Text>
      ) : (
        <Stepper active={stepIndex} size="sm">
          <Stepper.Step label={t("importCsv.steps.source")} />
          {showMapping && <Stepper.Step label={t("importCsv.steps.map")} />}
          <Stepper.Step label={t("importCsv.steps.review")} />
          <Stepper.Step label={t("importCsv.steps.done")} />
        </Stepper>
      )}

      {error != null && (
        <Alert color="red" icon={<IconAlertTriangle size={16} />}>
          <ErrorMessage error={error} />
        </Alert>
      )}

      {phase === "source" && (
        <Card withBorder>
          <Stack>
            {phone ? (
              <Select
                label={t("importCsv.formatLabel")}
                data={formats}
                value={format}
                onChange={pickFormat}
                allowDeselect={false}
              />
            ) : (
              <SegmentedControl value={format} onChange={pickFormat} data={formats} />
            )}
            {format === "plugin" && (
              <Select
                label={t("importCsv.plugin")}
                placeholder={t("importCsv.pluginPlaceholder")}
                data={plugins.map((p) => ({ value: p.id, label: `${p.label} (${p.country})` }))}
                value={pluginId}
                onChange={(v) => {
                  setPluginId(v);
                  setContent("");
                  setFileName(null);
                }}
                searchable
              />
            )}
            <Select
              label={t("importCsv.account")}
              placeholder={t("importCsv.accountPlaceholder")}
              data={accounts.map((a) => ({ value: String(a.id), label: a.name }))}
              value={accountId}
              onChange={setAccountId}
              searchable
            />
            <FileInput
              label={t("importCsv.file")}
              placeholder={fileName ?? t("importCsv.filePlaceholder")}
              accept={fileAccept}
              leftSection={<IconFileImport size={16} />}
              onChange={onPickFile}
              data-import-file="csv"
              clearable
              disabled={format === "plugin" && !pluginId}
            />
            {format === "generic" && phone && (
              <>
                <SimpleGrid cols={2} spacing="sm">
                  {delimiterField}
                  {dateField}
                </SimpleGrid>
                {decimalField}
                {headerSwitch}
              </>
            )}
            {format === "generic" && !phone && (
              <Group grow>
                {delimiterField}
                {decimalField}
                {headerSwitch}
              </Group>
            )}
            {((format === "generic" && !phone) || format === "qif") && dateField}
            <Group justify="flex-end">
              <Button
                fullWidth={phone}
                disabled={!content || !accountId || (format === "plugin" && !pluginId)}
                loading={preview.isPending}
                onClick={() => void startFromSource()}
              >
                {t("importCsv.next")}
              </Button>
            </Group>
          </Stack>
        </Card>
      )}

      {phase === "source" && phone && (
        <div data-testid="import-rules">
          <Group justify="space-between" align="center" wrap="nowrap">
            <Text fz={15} fw={700}>
              {t("importCsv.rulesTitle")}
            </Text>
            <Button component={Link} to="/assignments" variant="subtle" px={8} h={44}>
              {t("importCsv.openRules")}
            </Button>
          </Group>
          <Text fz={13} c="dimmed">
            {importRules > 0
              ? t("importCsv.rulesRun", { count: importRules })
              : t("importCsv.rulesNone")}
          </Text>
        </div>
      )}

      {phase === "map" && (
        <Card withBorder>
          <Stack>
            {remembered ? (
              <RememberedBar
                mapping={remembered}
                onForget={() => remembered.id && forget.mutate(remembered.id)}
              />
            ) : proposed ? (
              <CsvProposalBox proposal={proposed} madeOn={proposed.madeOn} />
            ) : (
              propose.isPending && (
                <Group gap="xs">
                  <Loader size="xs" />
                  <Text size="sm" c="dimmed">
                    {t("importCsv.ai.asking")}
                  </Text>
                </Group>
              )
            )}
            <Text size="sm" c="dimmed">
              {t("importCsv.mapHint")}
            </Text>
            <ImportColumns
              columns={columns}
              sample={sample}
              mapping={mapping}
              proposed={proposed?.mapping}
              phone={phone}
              onChange={setMapping}
            />
            <Switch
              label={t("importCsv.invertAmount")}
              description={t("importCsv.invertAmountHint")}
              checked={invertAmount}
              onChange={(e) => setInvertAmount(e.currentTarget.checked)}
            />
            {hasHeader && (
              <Checkbox
                label={t("importCsv.remember")}
                checked={remember}
                onChange={(e) => setRemember(e.currentTarget.checked)}
              />
            )}
            <Group justify="space-between">
              <Button variant="default" onClick={() => setPhase("source")}>
                {t("importCsv.back")}
              </Button>
              <Button
                disabled={!mappingValid}
                loading={preview.isPending}
                onClick={() => void previewToReview(applyRules)}
              >
                {t("importCsv.preview")}
              </Button>
            </Group>
          </Stack>
        </Card>
      )}

      {phase === "review" && (
        <Card withBorder>
          <Stack>
            <Group justify="space-between">
              <Switch
                label={t("importCsv.applyRules")}
                checked={applyRules}
                onChange={(e) => void toggleApplyRules(e.currentTarget.checked)}
              />
              <Text size="sm" c="dimmed">
                {t("importCsv.willImport", { count: includeCount })}
              </Text>
            </Group>
            {phone ? (
              // A phone (#925): a card per row, its fields under it, as
              // nothing sideways fits at 390px.
              <div
                data-testid="import-review"
                style={{
                  margin: "0 calc(-1 * var(--card-padding))",
                  borderTop: "1px solid var(--cb-ledger-border)",
                  borderBottom: "1px solid var(--cb-ledger-border)",
                }}
              >
                {rows.map((r, i) => (
                  <div key={i} className={reg.row}>
                    <div className={reg.rowBody}>
                      <div className={reg.l1}>
                        <Checkbox
                          checked={r.include}
                          disabled={!!r.error}
                          onChange={(e) => toggleRow(i, e.currentTarget.checked)}
                          // The name blurs in privacy mode, not the box: it
                          // still takes the tap.
                          label={<span data-cb-sensitive>{r.payee || t("register.noPayee")}</span>}
                          styles={{
                            root: { flex: 1, minWidth: 0 },
                            body: { alignItems: "center", minHeight: 44 },
                            labelWrapper: { minWidth: 0 },
                            label: { fontSize: 15, fontWeight: 600 },
                          }}
                        />
                        <span className={reg.amount} data-cb-sensitive>
                          {r.error ? "—" : fmtAmount(r.amount)}
                        </span>
                      </div>
                      <div className={reg.l2}>
                        <span className={reg.x}>
                          {/^\d{4}-\d{2}-\d{2}$/.test(r.date) ? cellDate(r.date) : r.date || "—"}
                        </span>
                      </div>
                      <Stack gap={6} mt={6}>
                        {hasMarks(r) && marks(r, i)}
                        {categoryField(r, i)}
                        {tagsField(r, i)}
                      </Stack>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <Table.ScrollContainer minWidth={720}>
                <Table striped highlightOnHover>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th />
                      <Table.Th>{t("importCsv.fields.date")}</Table.Th>
                      <Table.Th>{t("importCsv.fields.payee")}</Table.Th>
                      <Table.Th miw={170}>{t("importCsv.fields.category")}</Table.Th>
                      <Table.Th miw={150}>{t("importCsv.fields.tags")}</Table.Th>
                      <Table.Th ta="right">{t("importCsv.fields.amount")}</Table.Th>
                      <Table.Th />
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {rows.map((r, i) => (
                      <Table.Tr
                        key={i}
                        c={r.error ? "red" : r.match === "imported" ? "dimmed" : undefined}
                        onMouseDown={rowMouseDown}
                        onClick={(e) => {
                          const sel = rowClick(
                            e,
                            rows.map((_, n) => n),
                            i,
                            rowAnchor,
                            null,
                            (n) => pickable(rows[n]),
                          );
                          if (!sel) return;
                          if (sel.mode === "toggle") toggleRow(i, !r.include);
                          else
                            setRows((rs) =>
                              rs.map((x, idx) =>
                                idx >= sel.from && idx <= sel.to && pickable(x)
                                  ? { ...x, include: true }
                                  : x,
                              ),
                            );
                        }}
                      >
                        <Table.Td>
                          <Checkbox
                            checked={r.include}
                            disabled={!!r.error}
                            onChange={(e) => toggleRow(i, e.currentTarget.checked)}
                          />
                        </Table.Td>
                        <Table.Td>{r.date || "—"}</Table.Td>
                        <Table.Td data-cb-sensitive>{r.payee}</Table.Td>
                        <Table.Td>{categoryField(r, i)}</Table.Td>
                        <Table.Td>{tagsField(r, i)}</Table.Td>
                        <Table.Td ta="right" data-cb-sensitive>
                          {r.error ? "—" : fmtAmount(r.amount)}
                        </Table.Td>
                        <Table.Td>{marks(r, i)}</Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            )}
            <Group justify="space-between">
              <Button variant="default" onClick={() => setPhase(showMapping ? "map" : "source")}>
                {t("importCsv.back")}
              </Button>
              <Button
                disabled={includeCount === 0}
                loading={commit.isPending}
                onClick={() => commit.mutate()}
              >
                {t("importCsv.import", { count: includeCount })}
              </Button>
            </Group>
          </Stack>
        </Card>
      )}

      {phase === "done" && (
        <Alert color="green" title={t("importCsv.done")}>
          <Stack align="flex-start">
            <Text>{t("importCsv.createdCount", { count: created })}</Text>
            {updated > 0 && <Text>{t("importCsv.updatedCount", { count: updated })}</Text>}
            <Group>
              <Button onClick={() => navigate("/transactions?unc=1")}>
                {t("importCsv.reviewImported")}
              </Button>
              <Button variant="light" onClick={reset}>
                {t("importCsv.importAnother")}
              </Button>
            </Group>
          </Stack>
        </Alert>
      )}
    </Stack>
  );
}
