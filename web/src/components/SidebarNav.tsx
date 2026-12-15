import {
  Box,
  Collapse,
  Divider,
  Group,
  Indicator,
  NavLink,
  Stack,
  Text,
  Tooltip,
  UnstyledButton,
  VisuallyHidden,
} from "@mantine/core";
import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { matchPath, NavLink as RouterNavLink, useLocation } from "react-router-dom";

import { NAV } from "./shellTheme";

import {
  AI_SETTINGS_KEY,
  aiInsightsOn,
  getAISettings,
  getTransactionReviewCounts,
  listAccounts,
} from "../api/client";
import { useAuth } from "../auth/AuthProvider";
import { formatMinor } from "../money";
import { negativeOnlyColor } from "../amountTone";
import { useWallet } from "../wallet/WalletProvider";
import { NAV_ITEMS, type NavItemDef } from "./navItems";
import { migrateNavLayout, type NavGroupLayout } from "./navLayout";
import { pickSidebarAccounts } from "./sidebarAccounts";

// Which nav sections the user has collapsed. This is a per-device UI convenience,
// so it lives in localStorage rather than synced preferences.
const COLLAPSED_KEY = "cb.nav.collapsedGroups";

// Data starts closed (#812): its pages are set up once and visited now and
// then, and closed it leaves the whole menu room at 900px.
const COLLAPSED_BY_DEFAULT = ["wallet"];

function loadCollapsed(): Set<string> {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : COLLAPSED_BY_DEFAULT);
  } catch {
    return new Set(COLLAPSED_BY_DEFAULT);
  }
}

function saveCollapsed(s: Set<string>) {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...s]));
  } catch {
    // storage unavailable (private window / blocked) — collapse is non-essential.
  }
}

// SidebarNav renders the navigation from the user's customizable layout: each
// visible group, with its visible items and separators. The same component drives desktop, the collapsed icon rail, and
// the mobile drawer, so all three stay in sync with the saved layout.
export function SidebarNav({
  railMode,
  onNavigate,
}: {
  railMode: boolean;
  onNavigate?: () => void;
}) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const isAdmin = Boolean(user?.isAdmin);

  const byTo = useMemo(() => new Map(NAV_ITEMS.map((i) => [i.to, i])), []);
  const layout = useMemo(
    () => migrateNavLayout(user?.preferences?.navLayout),
    [user?.preferences?.navLayout],
  );

  const ai = useQuery({
    // Part of the shell: its failure must not take the page down (queryClient.ts).
    throwOnError: false,
    queryKey: AI_SETTINGS_KEY,
    queryFn: getAISettings,
    enabled: !__DEMO__,
  });
  const canSee = (i: NavItemDef) =>
    (!i.adminOnly || isAdmin) && (i.to !== "/insights" || aiInsightsOn(ai.data));
  const groupLabel = (g: NavGroupLayout) => g.label ?? (g.labelKey ? t(g.labelKey) : "");

  // Resolve each visible group to its renderable items + separators. Groups with
  // no visible item are dropped so an empty header never shows.
  const groups = layout.groups
    .filter((g) => !g.hidden)
    .map((g) => {
      const entries = g.entries
        .map((e, idx) => {
          if (e.kind === "separator") return { key: e.id, sep: true as const };
          const item = byTo.get(e.to);
          if (e.hidden || !item || !canSee(item)) return null;
          return { key: `${g.id}:${e.to}:${idx}`, item };
        })
        .filter(
          (e): e is { key: string; sep: true } | { key: string; item: NavItemDef } => e != null,
        );
      return { id: g.id, label: groupLabel(g), entries };
    })
    .filter((g) => g.entries.some((e) => "item" in e));

  const [collapsed, setCollapsed] = useState<Set<string>>(loadCollapsed);
  // A closed group holding the page you are on opens, so its link shows.
  const { pathname } = useLocation();
  const holdsCurrent = (g: (typeof groups)[number]) =>
    g.entries.some(
      (e) => "item" in e && matchPath({ path: e.item.to, end: e.item.end }, pathname) !== null,
    );
  // An opened group is brought into view: in a phone's drawer Data opens below
  // the fold, and a list that grew out of sight looks empty.
  const boxes = useRef(new Map<string, HTMLDivElement>());
  const reveal = (key: string) =>
    setTimeout(
      () =>
        boxes.current.get(key)?.scrollIntoView({
          block: "nearest",
          behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        }),
      250,
    );
  const toggle = (key: string) => {
    if (collapsed.has(key)) reveal(key);
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      saveCollapsed(next);
      return next;
    });
  };

  // Collapsed rail: icons only (tooltips), a small gap between sections.
  if (railMode) {
    return (
      <Stack gap={4}>
        {groups.map((g, i) => (
          <Stack key={g.id} gap={4}>
            {/* The groups stay apart on the rail too. */}
            {i > 0 && <Divider my={4} />}
            {g.entries.map((e) =>
              "sep" in e ? (
                <Divider key={e.key} my={2} />
              ) : (
                <RailIcon key={e.key} item={e.item} onNavigate={onNavigate} />
              ),
            )}
          </Stack>
        ))}
      </Stack>
    );
  }

  return (
    // A group break is sixteen pixels; between siblings there is one. That gap
    // is the whole of the grouping — no rules, no boxes — so the two have to be
    // clearly different sizes or the list reads as one undifferentiated column.
    <Stack gap={NAV.groupGap}>
      {groups.map((g) => {
        const isCollapsed = collapsed.has(g.id) && !holdsCurrent(g);
        return (
          <Box
            key={g.id}
            ref={(el: HTMLDivElement | null) => {
              if (el) boxes.current.set(g.id, el);
              else boxes.current.delete(g.id);
            }}
          >
            <UnstyledButton
              onClick={() => toggle(g.id)}
              aria-expanded={!isCollapsed}
              className="cb-nav-group-toggle"
              style={{ width: "100%" }}
            >
              <Group gap={4} justify="space-between" wrap="nowrap" className="cb-nav-group-label">
                <Text inherit truncate>
                  {g.label}
                </Text>
                {/* Closed, the group says how many pages it holds. */}
                {isCollapsed && (
                  <span className="cb-nav-group-count">
                    {g.entries.filter((e) => "item" in e).length}
                  </span>
                )}
                {isCollapsed ? (
                  <IconChevronRight size={14} opacity={0.5} />
                ) : (
                  <IconChevronDown size={14} opacity={0.5} />
                )}
              </Group>
            </UnstyledButton>
            <Collapse expanded={!isCollapsed}>
              <Stack gap={NAV.itemGap}>
                {g.entries.map((e) =>
                  "sep" in e ? (
                    <Divider key={e.key} my={4} />
                  ) : (
                    <NavItemLink key={e.key} item={e.item} onNavigate={onNavigate} />
                  ),
                )}
              </Stack>
            </Collapse>
          </Box>
        );
      })}
      <SidebarBalances />
    </Stack>
  );
}

/**
 * The optional glance at a few account balances, at the foot of the sidebar.
 *
 * Off unless the user picks accounts in Settings, and capped at three there: it
 * answers "how much have I got?" without turning into a second Accounts page.
 * Only a negative balance is coloured — colouring the healthy ones too would
 * make the sidebar a traffic light.
 */
function SidebarBalances() {
  const { user } = useAuth();
  const { currentWallet } = useWallet();
  const walletId = currentWallet?.id ?? 0;
  const ids = user?.preferences?.sidebarAccountIds;

  const accountsQuery = useQuery({
    // Part of the shell: its failure must not take the page down (queryClient.ts).
    throwOnError: false,
    queryKey: ["accounts", walletId],
    queryFn: () => listAccounts(walletId),
    enabled: walletId > 0 && Boolean(ids?.length),
  });

  const shown = pickSidebarAccounts(accountsQuery.data ?? [], ids);
  if (shown.length === 0) return null;

  return (
    <Box mt="md" pt="xs" style={{ borderTop: "1px solid var(--mantine-color-default-border)" }}>
      <Stack gap={4} px="xs">
        {shown.map((a) => (
          <Group key={a.id} justify="space-between" gap="xs" wrap="nowrap">
            <Text size="sm" c="dimmed" truncate>
              {a.name}
            </Text>
            <Text data-cb-sensitive size="sm" ff="monospace" c={negativeOnlyColor(a.balance)}>
              {formatMinor(a.balance, {
                fracDigits: a.currencyFracDigits,
                decimalChar: a.currencyDecimalChar,
                groupChar: a.currencyGroupChar,
                symbol: "",
                symbolPrefix: false,
              })}
            </Text>
          </Group>
        ))}
      </Stack>
    </Box>
  );
}

/**
 * How many rows wait in Review (#812, G2): the uncategorised and the possible
 * duplicates, the counts the overview reads too (#832). Nothing while it is
 * unknown or none.
 */
function useReviewWaiting(item: NavItemDef): number {
  const { currentWallet } = useWallet();
  const walletId = currentWallet?.id ?? 0;
  const counts = useQuery({
    // Part of the shell: its failure must not take the page down (queryClient.ts).
    throwOnError: false,
    queryKey: ["review", walletId, "counts"],
    queryFn: () => getTransactionReviewCounts(walletId),
    enabled: walletId > 0 && item.to === "/review",
  });
  return item.to === "/review" && counts.data
    ? counts.data.needsCategory + counts.data.duplicates
    : 0;
}

function NavItemLink({ item, onNavigate }: { item: NavItemDef; onNavigate?: () => void }) {
  const { t } = useTranslation();
  const waiting = useReviewWaiting(item);
  return (
    <NavLink
      component={RouterNavLink}
      to={item.to}
      end={item.end}
      onClick={onNavigate}
      label={t(item.labelKey)}
      leftSection={<item.icon size={18} />}
      rightSection={
        // The name is the visible text, so it holds the count (axe label-content-name-mismatch).
        waiting > 0 ? (
          <>
            <span className="cb-nav-count">{waiting}</span>
            <VisuallyHidden>{" " + t("nav.waitingSuffix", { count: waiting })}</VisuallyHidden>
          </>
        ) : undefined
      }
      data-tour={item.to === "/settings" ? "settings" : undefined}
    />
  );
}

function RailIcon({ item, onNavigate }: { item: NavItemDef; onNavigate?: () => void }) {
  const { t } = useTranslation();
  const waiting = useReviewWaiting(item);
  return (
    <Tooltip
      label={waiting > 0 ? t("nav.reviewWaiting", { count: waiting }) : t(item.labelKey)}
      position="right"
      withinPortal
    >
      <NavLink
        component={RouterNavLink}
        to={item.to}
        end={item.end}
        onClick={onNavigate}
        aria-label={waiting > 0 ? t("nav.reviewWaiting", { count: waiting }) : t(item.labelKey)}
        leftSection={
          // On the rail, Review's count is a dot; the tooltip and name say it.
          <Indicator disabled={waiting === 0} color="yellow.5" size={8} offset={2}>
            <item.icon size={18} />
          </Indicator>
        }
        styles={{ body: { display: "none" } }}
      />
    </Tooltip>
  );
}
