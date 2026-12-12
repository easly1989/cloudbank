import { ActionIcon, Menu, UnstyledButton } from "@mantine/core";
import { IconChevronDown, IconDots, IconPlus } from "@tabler/icons-react";
import type { MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { Category } from "../../api/client";
import { amountColor } from "../../amountTone";
import { PhoneCard } from "../../components/dashboard/base/PhoneCard";
import reg from "../RegisterPhone.module.css";
import classes from "./categories.module.css";
import {
  barScale,
  isUnused,
  share,
  soleGroupNamed,
  type CategoryNode,
  type Section,
} from "./categoryTree";

export interface CategoryActions {
  onOpen: (c: Category) => void;
  onAddSub: (group: Category) => void;
  onMerge: (c: Category) => void;
  onDelete: (c: Category) => void;
}

interface ViewProps {
  sections: Section[];
  format: (amount: number) => string;
  /** "Not used since 3 Mar", for a row that held nothing in the period. */
  since: (lastDate: string | null) => string;
  actions: CategoryActions;
}

const stop = (fn: () => void) => (e: MouseEvent) => {
  e.stopPropagation();
  fn();
};

function useSectionLabel() {
  const { t } = useTranslation();
  return (sec: Section) =>
    sec.kind === "income" ? t("categories.section.income") : t("categories.section.expense");
}

function RowMenu({ c, actions }: { c: Category; actions: CategoryActions }) {
  const { t } = useTranslation();
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <ActionIcon
          variant="subtle"
          color="gray"
          size={30}
          aria-label={t("categories.actionsFor", { name: c.name })}
          onClick={(e) => e.stopPropagation()}
        >
          <IconDots size={16} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown onClick={(e) => e.stopPropagation()}>
        <Menu.Item onClick={() => actions.onOpen(c)}>{t("categories.edit")}</Menu.Item>
        {!c.parentId && (
          <Menu.Item onClick={() => actions.onAddSub(c)}>{t("categories.addSub")}</Menu.Item>
        )}
        <Menu.Item onClick={() => actions.onMerge(c)}>{t("categories.merge")}</Menu.Item>
        <Menu.Divider />
        <Menu.Item color="red" onClick={() => actions.onDelete(c)}>
          {t("categories.delete")}
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

/**
 * A: the categories as rows, in the register's card: a band per section with
 * its total, a row per group with its subcategories under it, and for each its
 * share of the section, its transactions and its amount over the period.
 */
export function CategoryRows({
  sections,
  format,
  since,
  actions,
  collapsed,
  onToggle,
}: ViewProps & { collapsed: Set<number>; onToggle: (id: number) => void }) {
  const { t } = useTranslation();
  const sectionLabel = useSectionLabel();

  const cells = (n: CategoryNode, scale: number, sec: Section) => {
    const count = n.category.parentId ? n.count : n.totalCount;
    const amount = n.category.parentId ? n.amount : n.total;
    return (
      <>
        <span className={classes.share}>
          <span className={classes.track}>
            <span
              className={classes.fill}
              style={{ width: `${Math.round((Math.abs(amount) / scale) * 100)}%` }}
            />
          </span>
          <span className={`${classes.pct} ${classes.mono}`}>{share(amount, sec.total)}%</span>
        </span>
        <span className={`${classes.r} ${classes.mono} ${classes.dim}`}>{count || ""}</span>
        {count > 0 ? (
          <span className={`${classes.r} ${classes.mono}`} style={{ color: amountColor(amount) }}>
            {format(amount)}
          </span>
        ) : (
          <span className={classes.last}>
            {since(n.category.parentId ? n.lastDate : n.lastAny)}
          </span>
        )}
        <span>
          <RowMenu c={n.category} actions={actions} />
        </span>
      </>
    );
  };

  return (
    <div className={classes.card} data-testid="categories-rows">
      <div className={`${classes.tr} ${classes.head}`} role="presentation">
        <span>{t("categories.col.category")}</span>
        <span>{t("categories.col.share")}</span>
        <span className={classes.r}>{t("categories.col.transactions")}</span>
        <span className={classes.r}>{t("categories.col.amount")}</span>
        <span />
      </div>
      {sections.map((sec) => {
        const scale = barScale(sec);
        return (
          <div key={sec.kind} role="group" aria-label={sectionLabel(sec)}>
            <div className={`${classes.tr} ${classes.section}`}>
              <span>{sectionLabel(sec)}</span>
              <span />
              <span
                className={`${classes.r} ${classes.mono} ${classes.dim}`}
                style={{ fontWeight: 400 }}
              >
                {sec.count}
              </span>
              <span
                className={`${classes.r} ${classes.mono}`}
                style={{ color: amountColor(sec.total) }}
              >
                {format(sec.total)}
              </span>
              <span />
            </div>
            {sec.groups.map((g) => {
              const open = !collapsed.has(g.category.id);
              const hasSubs = g.subs.length > 0;
              return (
                <div key={g.category.id} data-testid={`category-group-${g.category.id}`}>
                  <div
                    className={`${classes.tr} ${classes.group} ${g.totalCount === 0 ? classes.unused : ""}`}
                    data-row
                    onClick={() => actions.onOpen(g.category)}
                  >
                    <span className={classes.name}>
                      {hasSubs ? (
                        <UnstyledButton
                          className={classes.chev}
                          aria-expanded={open}
                          aria-label={t(open ? "categories.collapse" : "categories.expand", {
                            name: g.category.name,
                          })}
                          onClick={stop(() => onToggle(g.category.id))}
                        >
                          <IconChevronDown size={14} />
                        </UnstyledButton>
                      ) : (
                        <span className={classes.chev} />
                      )}
                      <UnstyledButton
                        className={classes.nameButton}
                        onClick={stop(() => actions.onOpen(g.category))}
                      >
                        {g.category.name}
                      </UnstyledButton>
                      {hasSubs && <span className={classes.subCount}>{g.subs.length}</span>}
                      <UnstyledButton
                        className={classes.addSub}
                        aria-label={t("categories.addSubTo", { name: g.category.name })}
                        onClick={stop(() => actions.onAddSub(g.category))}
                      >
                        <IconPlus size={13} />
                        {t("categories.subcategory")}
                      </UnstyledButton>
                    </span>
                    {cells(g, scale, sec)}
                  </div>
                  {open &&
                    g.subs.map((s) => (
                      <div
                        key={s.category.id}
                        className={`${classes.tr} ${classes.sub} ${isUnused(s) ? classes.unused : ""}`}
                        data-row
                        onClick={() => actions.onOpen(s.category)}
                      >
                        <span className={classes.name}>
                          <span className={classes.chev} />
                          <UnstyledButton
                            className={classes.nameButton}
                            onClick={stop(() => actions.onOpen(s.category))}
                          >
                            {s.category.name}
                          </UnstyledButton>
                        </span>
                        {cells(s, scale, sec)}
                      </div>
                    ))}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

/**
 * B: an index. Each section under a heading with its total, and its groups in
 * columns, each with its share, a bar and its subcategories under it.
 */
export function CategoryIndex({ sections, format, since, actions }: ViewProps) {
  const { t } = useTranslation();
  const sectionLabel = useSectionLabel();
  const lastOr = (count: number, amount: number, last: string | null): ReactNode =>
    count > 0 ? format(amount) : <span className={classes.lastInline}>{since(last)}</span>;

  return (
    <div className={classes.index} data-testid="categories-index">
      {sections.map((sec) => {
        const scale = barScale(sec);
        return (
          <section key={sec.kind} aria-label={sectionLabel(sec)}>
            <div className={classes.secHead}>
              <h3>{sectionLabel(sec)}</h3>
              <span className={classes.secMeta}>
                {t("categories.index.meta", {
                  transactions: t("categories.index.transactions", { count: sec.count }),
                  groups: t("categories.index.groups", { count: sec.groups.length }),
                })}
              </span>
              <span
                className={`${classes.secTotal} ${classes.mono}`}
                style={{ color: amountColor(sec.total) }}
              >
                {format(sec.total)}
              </span>
            </div>
            <div className={classes.columns}>
              {sec.groups.map((g) => (
                <div key={g.category.id} className={classes.g}>
                  <UnstyledButton
                    className={`${classes.gHead} ${g.totalCount === 0 ? classes.unused : ""}`}
                    onClick={() => actions.onOpen(g.category)}
                  >
                    <span className={classes.gName}>{g.category.name}</span>
                    <span className={classes.gPct}>{share(g.total, sec.total)}%</span>
                    <span
                      className={`${classes.gTotal} ${classes.mono}`}
                      style={{ color: amountColor(g.total) }}
                    >
                      {lastOr(g.totalCount, g.total, g.lastAny)}
                    </span>
                  </UnstyledButton>
                  <div className={classes.gBar}>
                    <span style={{ width: `${Math.round((Math.abs(g.total) / scale) * 100)}%` }} />
                  </div>
                  {g.subs.map((s) => (
                    <UnstyledButton
                      key={s.category.id}
                      className={`${classes.row} ${isUnused(s) ? classes.unused : ""}`}
                      onClick={() => actions.onOpen(s.category)}
                    >
                      <span>{s.category.name}</span>
                      <span className={`${classes.rowCount} ${classes.mono}`}>{s.count || ""}</span>
                      <span
                        className={`${classes.rowAmount} ${classes.mono}`}
                        style={{ color: amountColor(s.amount) }}
                      >
                        {lastOr(s.count, s.amount, s.lastDate)}
                      </span>
                    </UnstyledButton>
                  ))}
                  <UnstyledButton
                    className={classes.gAdd}
                    aria-label={t("categories.addSubTo", { name: g.category.name })}
                    onClick={() => actions.onAddSub(g.category)}
                  >
                    <IconPlus size={14} />
                    {t("categories.addSub")}
                  </UnstyledButton>
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/**
 * The phone (#925, Categories of #824): a card per section with its total, a
 * band per group with its total, and a two-line card per subcategory with its
 * 12-month amount and transactions. Amounts are as large as they are, without
 * a sign: the section says which way they go. One that goes the other way (a
 * net refund in Spending) keeps its sign and its colour. A group with no
 * subcategories is a card of its own; a band opens its group, where
 * + Subcategory is.
 */
export function CategoryPhoneList({ sections, format, since, actions }: ViewProps) {
  const { t } = useTranslation();
  const sectionLabel = useSectionLabel();
  const fig = (amount: number, kind: Section["kind"]) => {
    const against = kind === "income" ? amount < 0 : amount > 0;
    return (
      <span data-cb-sensitive style={against ? { color: amountColor(amount) } : undefined}>
        {format(against ? amount : Math.abs(amount))}
      </span>
    );
  };
  const sole = (sec: Section) => soleGroupNamed(sec, sectionLabel(sec));
  const card = (n: CategoryNode, sub: boolean, kind: Section["kind"]) => (
    <PhoneCard
      key={n.category.id}
      onClick={() => actions.onOpen(n.category)}
      who={<span className={classes.pname}>{n.category.name}</span>}
      plain
      figure={n.count > 0 ? fig(n.amount, kind) : ""}
      className={sub ? classes.psub : classes.pleaf}
      tail={null}
    >
      {n.count > 0 ? t("categories.transactions", { count: n.count }) : since(n.lastDate)}
    </PhoneCard>
  );

  return (
    <>
      {sections.map((sec) => (
        <section
          key={sec.kind}
          className={classes.pcard}
          aria-label={sectionLabel(sec)}
          data-testid={`categories-phone-${sec.kind}`}
        >
          <div className={sole(sec) ? `${classes.phead} ${classes.popen}` : classes.phead}>
            <h2>
              {sole(sec) ? (
                // No band for the group: the header opens it, + Subcategory and all.
                <UnstyledButton
                  className={classes.pcover}
                  aria-label={t("categories.openGroup", { name: sectionLabel(sec) })}
                  onClick={() => actions.onOpen(sole(sec)!.category)}
                >
                  {sectionLabel(sec)}
                </UnstyledButton>
              ) : (
                sectionLabel(sec)
              )}
            </h2>
            <span
              className={classes.mono}
              style={sec.kind === "income" ? { color: amountColor(sec.total) } : undefined}
            >
              {fig(sec.total, sec.kind)}
            </span>
          </div>
          {sole(sec)?.subs.map((s) => card(s, false, sec.kind)) ??
            sec.groups.flatMap((g) =>
              g.subs.length > 0
                ? [
                    <UnstyledButton
                      key={g.category.id}
                      className={`${reg.band} ${classes.pband}`}
                      onClick={() => actions.onOpen(g.category)}
                    >
                      <span data-truncate-ok>{g.category.name}</span>
                      <span className={classes.mono}>
                        {g.totalCount > 0 ? fig(g.total, sec.kind) : ""}
                      </span>
                    </UnstyledButton>,
                    ...g.subs.map((s) => card(s, true, sec.kind)),
                  ]
                : [card(g, false, sec.kind)],
            )}
        </section>
      ))}
    </>
  );
}
