import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  AI_SETTINGS_KEY,
  getAISettings,
  proposeCategories,
  type CategoryProposal,
} from "../api/client";
import { useAskPastLimit } from "../components/aiLimit";
import { aiFeatureOn } from "../components/proposalData";
import { notifyError } from "../notifyError";

/** What was proposed for a row of Review's needs-category list (#706). */
export type Draft = {
  payeeId: number | null;
  categoryId: number | null;
  source: CategoryProposal["source"];
  picked: boolean;
};

/**
 * "Propose categories" and what it proposed (#706), held by the page: on a
 * phone the bar's middle button asks for them (#923).
 */
export function useCategoryProposals(walletId: number) {
  const { i18n } = useTranslation();
  const settings = useQuery({ queryKey: AI_SETTINGS_KEY, queryFn: getAISettings });
  const aiOn = aiFeatureOn(settings.data, walletId, "suggest");
  const askPastLimit = useAskPastLimit();
  // The proposals by row; null until asked for. Rows gone from the list
  // (filed elsewhere) are simply not shown.
  const [drafts, setDrafts] = useState<Map<number, Draft> | null>(null);
  const [madeOn, setMadeOn] = useState("");
  const [none, setNone] = useState(false);
  const propose = useMutation({
    mutationFn: () => askPastLimit((confirm) => proposeCategories(walletId, confirm)),
    onSuccess: (res) => {
      if (!res) return;
      setNone(res.proposals.length === 0);
      setDrafts(
        new Map(
          res.proposals.map((p) => [
            p.id,
            {
              payeeId: p.payeeId,
              categoryId: p.categoryId ?? null,
              source: p.source,
              picked: p.categoryId !== undefined,
            },
          ]),
        ),
      );
      setMadeOn(
        new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "long" }).format(
          new Date(),
        ),
      );
    },
    onError: notifyError,
  });
  return { aiOn, drafts, setDrafts, madeOn, none, propose };
}

export type CategoryProposals = ReturnType<typeof useCategoryProposals>;
