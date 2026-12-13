import { useQueries, useQuery } from "@tanstack/react-query";

import { listGoalContributions, listGoals } from "../../api/client";
import { type GoalsView, viewOf } from "../../pages/goals/goalList";
import { useToday } from "../../useToday";

/**
 * The wallet's goals as the Goals page reads them: each open goal with its
 * money in and out, for its pace. Shared by the classic grid's goals widget
 * and the Goals section of the custom dashboard (#902).
 */
export function useGoalsView(
  walletId: number,
  fracDigits: number,
): { view: GoalsView; loaded: boolean } {
  const today = useToday();
  const goals = useQuery({
    queryKey: ["goals", walletId],
    queryFn: () => listGoals(walletId),
    enabled: walletId > 0,
  });
  const live = (goals.data ?? []).filter((g) => g.closedOn == null);
  const moves = useQueries({
    queries: live.map((g) => ({
      queryKey: ["goalContributions", walletId, g.id],
      queryFn: () => listGoalContributions(walletId, g.id),
      enabled: walletId > 0,
    })),
  });
  const view = viewOf(
    goals.data ?? [],
    new Map(live.map((g, i) => [g.id, moves[i]?.data ?? []])),
    today,
    fracDigits,
  );
  return { view, loaded: goals.isSuccess };
}
