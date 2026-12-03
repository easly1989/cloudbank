import { Group, Portal, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { getTransaction, listCategories, type RegisterRow } from "../api/client";
import { amountColor } from "../amountTone";
import { useDateFormat } from "../dates";
import { formatMinor, type MoneyFormat } from "../money";
import { useWallet } from "../wallet/WalletProvider";
import { categoryLabel } from "./payees/payeeList";
import classes from "./RegisterTip.module.css";

// The register's hover tip (#878): the card itself. useRegisterTip decides
// when it shows and what for.

export type Tip =
  | { kind: "text"; el: HTMLElement; label: string; text: string }
  | { kind: "row"; el: HTMLElement; row: RegisterRow };

export function TipCard({
  tip,
  fmt,
  who,
}: {
  tip: Tip;
  fmt: MoneyFormat;
  who: (row: RegisterRow) => string | undefined;
}) {
  // The portal mounts after the first render: the ref callback says when.
  const ref = useRef<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState(false);
  const id = useId();

  // Placed once it has a size, and again when it changes (a split's lines
  // arriving): under the row, so it never covers the row being read (#880),
  // above it when there is no room, and kept inside the window. A text lines
  // up with its cell, a row card with the row's first text.
  useLayoutEffect(() => {
    const box = ref.current;
    if (!mounted || !box) return;
    const place = () => {
      // Its cell was replaced: it stays where it is until it is given the new one.
      if (!tip.el.isConnected) return;
      const row = (tip.el.closest<HTMLElement>("[data-row-id]") ?? tip.el).getBoundingClientRect();
      const { offsetWidth: w, offsetHeight: h } = box;
      const gap = tip.kind === "text" ? 8 : 4;
      let top = row.bottom + gap;
      if (top + h > window.innerHeight - 8) top = Math.max(8, row.top - h - gap);
      // The arrow points at the cell, from whichever side it went.
      box.dataset.side = top > row.top ? "below" : "above";
      const lead =
        tip.kind === "text" ? tip.el : (tip.el.querySelector<HTMLElement>("[data-tip]") ?? tip.el);
      const left = lead.getBoundingClientRect().left - (tip.kind === "text" ? 12 : 0);
      box.style.left = `${Math.max(8, Math.min(left, window.innerWidth - w - 8))}px`;
      box.style.top = `${top}px`;
      box.dataset.placed = "";
    };
    place();
    const grows = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    grows?.observe(box);
    // Read out with what it belongs to.
    // The ledger too: it is what has focus while the arrows move the cursor.
    const described = [tip.el, tip.el.closest<HTMLElement>('[role="region"]')].filter(
      (x): x is HTMLElement => x != null,
    );
    described.forEach((x) => x.setAttribute("aria-describedby", id));
    return () => {
      grows?.disconnect();
      described.forEach((x) => x.removeAttribute("aria-describedby"));
    };
  }, [tip, id, mounted]);

  return (
    <Portal>
      <div
        ref={(el) => {
          ref.current = el;
          setMounted(!!el);
        }}
        id={id}
        role="tooltip"
        className={classes.tip}
        data-kind={tip.kind}
        data-testid="register-tip"
      >
        {tip.kind === "text" ? (
          <>
            <div className={classes.label}>{tip.label}</div>
            <div className={classes.full}>{tip.text}</div>
          </>
        ) : (
          <RowCard row={tip.row} fmt={fmt} who={who(tip.row)} />
        )}
      </div>
    </Portal>
  );
}

function RowCard({ row, fmt, who }: { row: RegisterRow; fmt: MoneyFormat; who?: string }) {
  const { t } = useTranslation();
  const fmtDate = useDateFormat();
  const { currentWallet } = useWallet();
  const walletId = currentWallet?.id ?? 0;
  // A split's lines are not in the register's rows: asked for when its card
  // opens, and kept, so the next time it opens at once.
  const split = row.isSplit && walletId > 0;
  const whole = useQuery({
    queryKey: ["transaction", walletId, row.id],
    queryFn: () => getTransaction(walletId, row.id),
    enabled: split,
    staleTime: 60_000,
  });
  const cats = useQuery({
    queryKey: ["categories", walletId],
    queryFn: () => listCategories(walletId),
    enabled: split,
  });
  const lines = whole.data?.splits ?? [];
  const catName = (cid?: number | null) => {
    const c = cid != null ? cats.data?.find((x) => x.id === cid) : undefined;
    return c ? categoryLabel(c, cats.data ?? []) : t("filters.uncategorised");
  };
  const attachments = row.attachmentCount ?? 0;

  return (
    <>
      <div className={classes.top}>
        <div className={classes.who}>{who || "—"}</div>
        <div className={classes.amount} style={{ color: amountColor(row.amount) }}>
          {formatMinor(row.amount, fmt)}
        </div>
      </div>
      {row.memo && <div className={classes.memo}>{row.memo}</div>}
      <dl className={classes.fields}>
        <dt>{t("transactions.date")}</dt>
        <dd>{fmtDate(row.date)}</dd>
        <dt>{t("transactions.category")}</dt>
        <dd>
          {row.transferId != null
            ? t("transfers.transfer")
            : row.isSplit
              ? lines.length > 0
                ? t("register.tip.split", { count: lines.length })
                : t("transactions.split")
              : (row.categoryName ?? t("filters.uncategorised"))}
        </dd>
        {row.paymentMode > 0 && (
          <>
            <dt>{t("transactions.paymentMode")}</dt>
            <dd>{t(`paymentModes.${row.paymentMode}`)}</dd>
          </>
        )}
        {row.tags.length > 0 && (
          <>
            <dt>{t("transactions.tags")}</dt>
            <dd>
              <Group gap={4}>
                {row.tags.map((tag) => (
                  <span key={tag} className={classes.chip}>
                    {tag}
                  </span>
                ))}
              </Group>
            </dd>
          </>
        )}
        {row.info && (
          <>
            <dt>{t("transactions.info")}</dt>
            <dd className={classes.mono}>{row.info}</dd>
          </>
        )}
        {attachments > 0 && (
          <>
            <dt>{t("attachments.title")}</dt>
            <dd>{t("register.tip.files", { count: attachments })}</dd>
          </>
        )}
        {row.status > 0 && (
          <>
            <dt>{t("transactions.status")}</dt>
            <dd>{t(`status.${row.status}`)}</dd>
          </>
        )}
        {row.fromMail && (
          <>
            <dt>{t("register.tip.source")}</dt>
            <dd>{t("register.fromMail")}</dd>
          </>
        )}
      </dl>
      {split && (
        <div className={classes.splits}>
          {whole.isPending || cats.isPending ? (
            <Text fz={12} c="dimmed">
              {t("register.tip.loading")}
            </Text>
          ) : (
            lines.map((s, i) => (
              <div key={i} className={classes.splitLine}>
                <span>{catName(s.categoryId)}</span>
                <span className={classes.mono} style={{ color: amountColor(s.amount) }}>
                  {formatMinor(s.amount, fmt)}
                </span>
              </div>
            ))
          )}
        </div>
      )}
      <div className={classes.foot}>{t("register.tip.edit")}</div>
    </>
  );
}
