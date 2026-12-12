import { Anchor, Button, Card, Group, Select, Stack, Table, Text } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { IconCalendar, IconSettings, IconSparkles } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router-dom";

import {
  AI_SENDS_KEY,
  AI_SETTINGS_KEY,
  aiReportsKey,
  aiReportsOn,
  generateAIReport,
  getAISettings,
  listAIReports,
  setAIReportFeedback,
  type AIReport,
  type AIReportFigures,
} from "../api/ai";
import { AiBox, type Feedback } from "../components/AiBox";
import { useAskPastLimit } from "../components/aiLimit";
import { BudgetProposal } from "../components/BudgetProposal";
import { GoalProposal } from "../components/GoalProposal";
import { aiFeatureOn, useProposal } from "../components/proposalData";
import { RuleProposal } from "../components/RuleProposal";
import { SavingsProposal } from "../components/SavingsProposal";
import { SubscriptionProposal } from "../components/SubscriptionProposal";
import { PageHeader } from "../components/PageHeader";
import { PhoneChoiceSheet } from "../components/PhoneChoiceSheet";
import { formatMinor } from "../money";
import { notifyError } from "../notifyError";
import { sensitive } from "../privacy";
import { useWallet } from "../wallet/WalletProvider";
import { InsightsAsk } from "./InsightsAsk";
import { InsightsFigures } from "./InsightsFigures";
import { monthName, paragraphs, periodLabel } from "./insightsText";
import { withAmounts } from "./withAmounts";

// AI insights (#696, #697): the reports the reader's own AI wrote on the
// wallet's numbers, monthly, weekly or yearly. The one a notification opened,
// or else the latest, is shown in full in the AI box, the others listed under
// it. Each report is its asker's alone, even in a shared wallet.

/** The last twelve complete months, newest first, as YYYY-MM: in UTC, as the server counts. */
function completeMonths(): string[] {
  const n = new Date();
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() - 1 - i, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  });
}

/** The report's heading in the box. */
function titleOf(r: AIReport, lang: string, t: TFunction): string {
  if (r.kind === "yearly") return t("insights.reportTitleYear", { year: r.period });
  if (r.kind === "weekly") return t("insights.reportTitleWeek");
  return t("insights.reportTitle", { month: monthName(r.period, lang, false) });
}

const madeOn = (iso: string, lang: string) =>
  new Intl.DateTimeFormat(lang, { day: "numeric", month: "long" }).format(new Date(iso));

/** The numbers CloudBank computed and gave the model: "Why?". */
function Why({ report }: { report: AIReport }) {
  const { t, i18n } = useTranslation();
  const b = report.basis;
  const fmt = (n: number) => formatMinor(n, b.currency);
  // The columns: the period, the one before, and the six-period average (none
  // for a year).
  const heads = (() => {
    if (report.kind === "yearly") return [report.period, String(Number(report.period) - 1)];
    if (report.kind === "weekly")
      return [t("insights.why.thisWeek"), t("insights.why.prevWeek"), t("insights.why.avgWeek")];
    const [y, m] = report.period.split("-").map(Number);
    const d = new Date(Date.UTC(y, m - 2, 1));
    const prev = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    return [
      monthName(report.period, i18n.language, false),
      monthName(prev, i18n.language, false),
      t("insights.why.avg"),
    ];
  })();
  const avg = heads.length === 3;
  const rows: [string, ...number[]][] = [
    ...(["income", "expense", "net"] as (keyof AIReportFigures)[]).map(
      (k): [string, ...number[]] => [t(`insights.why.${k}`), b.figures[k], b.prev[k], b.avg[k]],
    ),
    ...b.categories.map((c): [string, ...number[]] => [c.name, c.amount, c.prev, c.avg]),
  ].map(([k, ...v]) => [k, ...(avg ? v : v.slice(0, 2))]);
  return (
    <Stack gap={6}>
      <Table.ScrollContainer minWidth={360}>
        <Table fz="xs" withRowBorders={false} verticalSpacing={2}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th />
              {heads.map((h) => (
                <Table.Th key={h} ta="right">
                  {h}
                </Table.Th>
              ))}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map(([k, ...v], i) => (
              <Table.Tr key={i}>
                <Table.Td c="dimmed">{k}</Table.Td>
                {v.map((x, j) => (
                  <Table.Td key={j} ta="right" ff="monospace" {...sensitive}>
                    {fmt(x)}
                  </Table.Td>
                ))}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      <Text fz="xs" c="dimmed">
        {t("insights.why.note", { model: report.model })}
      </Text>
    </Stack>
  );
}

export function InsightsPage() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const { currentWallet } = useWallet();
  const walletId = currentWallet?.id ?? 0;
  const askPastLimit = useAskPastLimit();
  const phone = useMediaQuery("(max-width: 47.99em)") ?? false;
  const months = completeMonths();
  const [period, setPeriod] = useState(months[0]);
  const [monthOpen, setMonthOpen] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);
  // A notification opens its report with ?report=; a new one wins over a pick.
  const [params] = useSearchParams();
  const linked = Number(params.get("report")) || null;
  const [seenLink, setSeenLink] = useState(linked);
  if (linked !== seenLink) {
    setSeenLink(linked);
    setPicked(null);
  }

  const settings = useQuery({ queryKey: AI_SETTINGS_KEY, queryFn: getAISettings });
  const proposal = useProposal(walletId, "budget");
  const subscriptions = useProposal(walletId, "subscriptions");
  const savings = useProposal(walletId, "savings");
  const goals = useProposal(walletId, "goals");
  const rules = useProposal(walletId, "rules");
  const on = aiReportsOn(settings.data) && !settings.data?.walletsOff.includes(walletId);
  const askBox = aiFeatureOn(settings.data, walletId, "ask") && <InsightsAsk walletId={walletId} />;
  const reports = useQuery({
    queryKey: aiReportsKey(walletId),
    queryFn: () => listAIReports(walletId),
    enabled: on && walletId > 0,
  });

  const generate = useMutation({
    mutationFn: () => askPastLimit((confirm) => generateAIReport(walletId, period, confirm)),
    onSuccess: (r) => {
      if (!r) return; // the user kept to this month's limit
      setPicked(r.id);
      void qc.invalidateQueries({ queryKey: aiReportsKey(walletId) });
      void qc.invalidateQueries({ queryKey: AI_SENDS_KEY });
    },
    onError: notifyError,
  });

  const feedback = useMutation({
    mutationFn: ({ id, value }: { id: number; value: Feedback }) =>
      setAIReportFeedback(walletId, id, value),
    onMutate: ({ id, value }) =>
      qc.setQueryData<{ reports: AIReport[] }>(aiReportsKey(walletId), (cur) =>
        cur
          ? { reports: cur.reports.map((r) => (r.id === id ? { ...r, feedback: value } : r)) }
          : cur,
      ),
    onError: (err) => {
      notifyError(err);
      void qc.invalidateQueries({ queryKey: aiReportsKey(walletId) });
    },
  });

  const monthOptions = months.map((m) => ({ value: m, label: monthName(m, i18n.language) }));
  const header = (
    <PageHeader
      title={t("insights.title")}
      hint={t("insights.hint")}
      bar={{
        main: on
          ? {
              label: t("insights.generate"),
              short: t("insights.generateShort"),
              icon: IconSparkles,
              onClick: () => generate.mutate(),
              disabled: generate.isPending,
            }
          : undefined,
        // The month a report is made for, on a phone (#924): the page's one
        // choice, from the Filters slot.
        filters: on
          ? {
              label: t("insights.month"),
              icon: IconCalendar,
              open: monthOpen,
              onClick: () => setMonthOpen(true),
            }
          : null,
        more: [{ label: t("insights.toSettings"), icon: IconSettings, to: "/settings/ai" }],
      }}
      main={
        on && (
          <Button
            leftSection={<IconSparkles size={16} />}
            loading={generate.isPending}
            onClick={() => generate.mutate()}
          >
            {t("insights.generate")}
          </Button>
        )
      }
    />
  );
  // The month a report is made for: a choice of what the page shows, so it
  // stays in the page rather than in the bar (#811); a phone's is in the bar.
  const monthPicker = phone ? (
    <PhoneChoiceSheet
      opened={monthOpen}
      onClose={() => setMonthOpen(false)}
      title={t("insights.month")}
      options={monthOptions}
      value={period}
      onChange={setPeriod}
    />
  ) : (
    <Select
      aria-label={t("insights.month")}
      data={monthOptions}
      value={period}
      onChange={(v) => v && setPeriod(v)}
      allowDeselect={false}
      w={200}
    />
  );

  // The proposals waiting (#698, #699, #705), shown with reports off too.
  const proposals = (proposal || subscriptions || savings || goals || rules) && (
    <Stack gap="xs">
      <Text fw={650} fz="sm">
        {t("insights.proposals")}
      </Text>
      {proposal && <BudgetProposal walletId={walletId} proposal={proposal} />}
      {subscriptions && <SubscriptionProposal walletId={walletId} proposal={subscriptions} />}
      {savings && <SavingsProposal walletId={walletId} proposal={savings} />}
      {goals && <GoalProposal walletId={walletId} proposal={goals} />}
      {rules && <RuleProposal walletId={walletId} proposal={rules} />}
    </Stack>
  );

  // Loading, not pending: on the demo the settings are never asked for (#837),
  // and a query that never runs stays pending for ever.
  if (settings.isLoading) return header;
  if (!on) {
    const walletOff = aiReportsOn(settings.data);
    return (
      <Stack gap="lg">
        {header}
        {askBox}
        <Card withBorder maw={560}>
          <Stack gap="xs">
            <Text fw={600}>{walletOff ? t("insights.walletOff") : t("insights.off")}</Text>
            <Text fz="sm" c="dimmed">
              {walletOff ? t("insights.walletOffHint") : t("insights.offHint")}
            </Text>
            <Anchor component={Link} to="/settings/ai" fz="sm">
              {t("insights.toSettings")}
            </Anchor>
          </Stack>
        </Card>
        {proposals}
      </Stack>
    );
  }

  const list = reports.data?.reports ?? [];
  const shown = list.find((r) => r.id === (picked ?? linked)) ?? list[0];
  const others = list.filter((r) => r !== shown);

  return (
    <Stack gap="lg">
      {header}
      {monthPicker}
      {askBox}
      <Stack gap="lg" maw={760}>
        {reports.isSuccess && !shown && (
          <Card withBorder>
            <Text fz="sm" c="dimmed">
              {t("insights.none")}
            </Text>
          </Card>
        )}
        {/* A phone opens on the report's figures (#924), the box's own width
            too narrow to pair them. */}
        {shown && phone && <InsightsFigures report={shown} />}
        {shown && (
          <AiBox
            key={shown.id}
            label={t("insights.label")}
            basis={t("insights.basis", {
              month: periodLabel(shown, i18n.language, t),
              date: madeOn(shown.createdAt, i18n.language),
            })}
            title={titleOf(shown, i18n.language, t)}
            why={<Why report={shown} />}
            feedback={shown.feedback}
            onFeedback={(value) => feedback.mutate({ id: shown.id, value })}
          >
            {paragraphs(shown.body).map((p, i) => (
              <p key={i}>{withAmounts(p)}</p>
            ))}
          </AiBox>
        )}
        {proposals}
        {others.length > 0 && (
          <Stack gap="xs">
            <Text fw={650} fz="sm">
              {t("insights.earlier")}
            </Text>
            <Card withBorder p={0}>
              {others.map((r, i) => (
                <Group
                  key={r.id}
                  justify="space-between"
                  wrap="nowrap"
                  p="md"
                  style={i > 0 ? { borderTop: "1px solid var(--cb-ledger-border)" } : undefined}
                >
                  <Stack gap={2} style={{ minWidth: 0 }}>
                    <Text fz="sm" fw={600}>
                      {periodLabel(r, i18n.language, t)}
                    </Text>
                    <Text fz="sm" c="dimmed" truncate {...sensitive}>
                      {paragraphs(r.body)[0] ?? ""}
                    </Text>
                  </Stack>
                  <Anchor
                    fz="sm"
                    component="button"
                    type="button"
                    mih={phone ? 44 : undefined}
                    aria-label={t("insights.readMonth", {
                      month: periodLabel(r, i18n.language, t),
                    })}
                    onClick={() => {
                      setPicked(r.id);
                      window.scrollTo({ top: 0 });
                    }}
                  >
                    {t("insights.read")}
                  </Anchor>
                </Group>
              ))}
            </Card>
          </Stack>
        )}
      </Stack>
    </Stack>
  );
}
