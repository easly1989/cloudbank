import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useMemo } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import {
  getBills,
  getBudgetReport,
  getTransactionReviewCounts,
  listGoals,
} from "../../../api/client";
import { shortDay } from "./listModel";
import { formatMagnitude } from "../../../money";
import { useToday } from "../../../useToday";
import { countReachedOpen } from "../../../pages/goals/goalList";
import { round, useProposal } from "../../proposalData";
import { useUnusual } from "../../unusualData";
import { buildAttentionItems, countOverBudget, monthRange } from "../attention";
import classes from "./BaseAttention.module.css";

interface Row {
  key: string;
  count: number;
  text: ReactNode;
  to: string;
  action: string;
}

/**
 * What wants doing, in the Base dashboard's E1 form (#814): a box with a line
 * per thing, a count, what it is and the one link that deals with it. The
 * lines are NeedsAttention's, plus each pending AI proposal as a line of its
 * own. Nothing at all when there is nothing to look at.
 *
 * Each list is asked for on its own and a failed one is simply left out, so
 * the others still show. Same query keys as NeedsAttention and the widgets.
 */
export function BaseAttention({ walletId }: { walletId: number }) {
  const { t, i18n } = useTranslation();
  const today = useToday();
  const { from, to } = useMemo(() => monthRange(new Date(`${today}T00:00:00`)), [today]);

  const review = useQuery({
    queryKey: ["review", walletId, "counts"],
    queryFn: () => getTransactionReviewCounts(walletId),
    enabled: walletId > 0,
    throwOnError: false,
  });
  const bills = useQuery({
    queryKey: ["bills", walletId],
    queryFn: () => getBills(walletId),
    enabled: walletId > 0,
    throwOnError: false,
  });
  const budget = useQuery({
    queryKey: ["budgetReport", walletId, from, to],
    queryFn: () => getBudgetReport(walletId, from, to),
    enabled: walletId > 0,
    throwOnError: false,
  });
  const goals = useQuery({
    queryKey: ["goals", walletId],
    queryFn: () => listGoals(walletId),
    enabled: walletId > 0,
    throwOnError: false,
  });
  const unusual = useUnusual(walletId);
  const budgetProposal = useProposal(walletId, "budget");
  const savingsProposal = useProposal(walletId, "savings");

  const items = buildAttentionItems({
    needsCategory: review.data?.needsCategory ?? 0,
    duplicates: review.data?.duplicates ?? 0,
    overdueBills: bills.data?.overdue ?? 0,
    overBudget: countOverBudget(budget.data?.rows),
    goalsReached: countReachedOpen(goals.data),
    unusual: unusual?.rows.length ?? 0,
  });

  const rows: Row[] = items.map((item) => {
    const late = bills.data?.bills.filter((b) => b.state === "overdue") ?? [];
    // One late bill is named, with what it costs and since when.
    const text =
      item.key === "overdueBills" && late.length === 1 ? (
        <Trans
          i18nKey="dashboard.base.attention.overdueBill"
          values={{
            name: late[0].name,
            amount: formatMagnitude(late[0].amount, late[0].currency),
            date: shortDay(late[0].dueDate, i18n.language),
          }}
          components={{ amount: <span data-cb-sensitive /> }}
        />
      ) : (
        t(`attention.${item.key}`, { count: item.count })
      );
    return {
      key: item.key,
      count: item.count,
      text,
      to: item.to,
      action: t(`attention.${item.key}Action`),
    };
  });

  // The proposals' boxes can only be acted on in their own pages: the line
  // links to where each box's button leads from the overview.
  if (budgetProposal)
    rows.push({
      key: "budgetProposal",
      count: budgetProposal.basis.rows.length,
      text: t("dashboard.base.attention.budgetProposal", {
        count: budgetProposal.basis.rows.length,
      }),
      to: "/budget",
      action: t("proposal.seeInBudget"),
    });
  if (savingsProposal) {
    const cur = savingsProposal.basis.currency;
    const kept = savingsProposal.basis.rows.reduce((s, r) => s + (r.recent ?? 0) - r.proposed, 0);
    const unit = 10 ** cur.fracDigits;
    rows.push({
      key: "savingsProposal",
      count: savingsProposal.basis.rows.length,
      text: (
        <Trans
          i18nKey="dashboard.base.attention.savingsProposal"
          values={{ amount: round(Math.round(kept / unit) * unit, cur) }}
          components={{ amount: <span data-cb-sensitive /> }}
        />
      ),
      to: "/insights",
      action: t("proposal.save.details"),
    });
  }

  if (rows.length === 0) return null;

  return (
    <section className={classes.box} aria-labelledby="base-attention-title">
      <h2 id="base-attention-title" className={classes.title}>
        {t("dashboard.base.attention.title", { count: rows.length })}
      </h2>
      <ul className={classes.list}>
        {rows.map((r) => (
          <li key={r.key} className={classes.row}>
            <span className={classes.count}>{r.count}</span>
            <span className={classes.text}>{r.text}</span>
            <Link to={r.to} className={`${classes.action} cb-attention-action`}>
              {r.action}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
