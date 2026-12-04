import {
  IconArrowsExchange,
  IconCalendarRepeat,
  IconCar,
  IconCategory,
  IconChartBar,
  IconCoin,
  IconInbox,
  IconLayoutDashboard,
  IconPigMoney,
  IconReportMoney,
  IconSparkles,
  IconTag,
  IconTemplate,
  IconUserDollar,
  IconWallet,
  IconWand,
} from "@tabler/icons-react";
import type { ComponentType } from "react";

export interface NavItemDef {
  to: string;
  labelKey: string;
  icon: ComponentType<{ size?: number | string }>;
  end: boolean;
  adminOnly: boolean;
}

// The full set of navigation destinations, in their default order.
//
// Bank sync is not among them (#504): the bank connections are a setting, under
// Settings › Bank sync. Review is (#812, G2 of the #810 mockup): it sits between
// Transactions and Schedules and says how many rows wait for it.
export const NAV_ITEMS: NavItemDef[] = [
  { to: "/", labelKey: "nav.dashboard", icon: IconLayoutDashboard, end: true, adminOnly: false },
  { to: "/accounts", labelKey: "nav.accounts", icon: IconWallet, end: false, adminOnly: false },
  {
    to: "/transactions",
    labelKey: "nav.transactions",
    icon: IconArrowsExchange,
    end: false,
    adminOnly: false,
  },
  { to: "/review", labelKey: "nav.review", icon: IconInbox, end: false, adminOnly: false },
  {
    to: "/schedules",
    labelKey: "nav.schedules",
    icon: IconCalendarRepeat,
    end: false,
    adminOnly: false,
  },
  { to: "/templates", labelKey: "nav.templates", icon: IconTemplate, end: false, adminOnly: false },
  { to: "/tags", labelKey: "nav.tags", icon: IconTag, end: false, adminOnly: false },
  { to: "/vehicles", labelKey: "nav.vehicles", icon: IconCar, end: false, adminOnly: false },
  { to: "/assignments", labelKey: "nav.assignments", icon: IconWand, end: false, adminOnly: false },
  { to: "/budget", labelKey: "nav.budget", icon: IconReportMoney, end: false, adminOnly: false },
  { to: "/goals", labelKey: "nav.goals", icon: IconPigMoney, end: false, adminOnly: false },
  { to: "/reports", labelKey: "nav.reports", icon: IconChartBar, end: false, adminOnly: false },
  // Shown only while the AI writes reports (#696): see SidebarNav.
  {
    to: "/insights",
    labelKey: "nav.aiInsights",
    icon: IconSparkles,
    end: false,
    adminOnly: false,
  },
  // Until #537 these three were reached only from Settings › wallet › Manage data.
  {
    to: "/categories",
    labelKey: "nav.categories",
    icon: IconCategory,
    end: false,
    adminOnly: false,
  },
  { to: "/payees", labelKey: "nav.payees", icon: IconUserDollar, end: false, adminOnly: false },
  { to: "/currencies", labelKey: "nav.currencies", icon: IconCoin, end: false, adminOnly: false },
];

export interface NavGroupDef {
  labelKey: string;
  /** Destination paths in this group, in display order. */
  items: string[];
}

// Destinations organized into sections (#812, B2 of the #810 mockup).
//
// Money is where the work is done, the overview first. Planning is what looks
// ahead or back: the budget, goals, reports, vehicles and the AI's reports.
// Data is what describes the wallet: the lists a transaction picks from, and
// the rules and templates that fill one in (#537). It comes last and starts
// closed: those pages are set up once and visited now and then. Any
// destination not listed here (a future one) falls into an "Other" group, so it
// never disappears from the nav.
export const NAV_GROUPS: NavGroupDef[] = [
  {
    labelKey: "nav.group.money",
    items: ["/", "/accounts", "/transactions", "/review", "/schedules"],
  },
  {
    labelKey: "nav.group.planning",
    items: ["/budget", "/goals", "/reports", "/vehicles", "/insights"],
  },
  {
    labelKey: "nav.group.wallet",
    items: ["/categories", "/payees", "/tags", "/assignments", "/templates", "/currencies"],
  },
];
