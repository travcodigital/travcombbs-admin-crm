import {
  ArrowLeftRight,
  FileText,
  SlidersHorizontal,
  PlaneTakeoff,
  ScrollText,
  GraduationCap,
  LayoutDashboard,
  Settings2,
  ArchiveX,
  Stamp,
  UserCog,
  Undo2,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import type { NavCounts } from "@/lib/nav-counts";

export type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  keywords?: string[];
  count?: keyof NavCounts;
  /** Mobile drawer: paths under this item that have their own entry, so they never highlight it as well. */
  except?: string;
  /** Mobile drawer: sub-pages start folded unless this section is open. */
  folded?: boolean;
  /** Nested sub-pages, shown under the item while its section is open. */
  children?: NavItem[];
};
export type NavGroup = { label: string; items: NavItem[] };

export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Workspace",
    items: [
      { href: "/students", label: "Students", icon: GraduationCap, keywords: ["admissions", "pipeline", "management"] },
      { href: "/visa", label: "Visa Management", icon: Stamp, keywords: ["visa", "embassy", "application", "approval", "documents", "journey"],
        children: [
          { href: "/visa/departure", label: "Departure", icon: PlaneTakeoff, keywords: ["departure", "flight", "ticket", "itinerary", "airport", "coordinator", "travel", "group"] },
        ],
      },
      { href: "/finance", label: "Finance", icon: Wallet, count: "payments",
        keywords: ["payments", "fees", "finance master", "master sheet", "apf", "instalment", "second instalment", "hostel", "trc", "documentation", "personal expenses", "fee register"],
        children: [
          { href: "/finance/logs", label: "Payment Logs", icon: ScrollText, keywords: ["transactions", "payment history", "receipts", "logged payments", "audit", "export"] },
        ],
      },
    ],
  },
  {
    label: "Admin",
    items: [{ href: "/settings", label: "Settings", icon: Settings2, keywords: ["templates", "universities", "roles", "fees", "forex", "refunds"] }],
  },
];

/**
 * 052 Owner-only pages. Visibility only — the proxy, requireOwner() and the database enforce access; the shell gets
 * `isOwner` from the server (database role), never from client state.
 */
export const DELETED_STUDENTS_ITEM: NavItem = {
  href: "/deleted-students", label: "Deleted Students Log", icon: ArchiveX,
  keywords: ["deleted", "removed", "audit", "deletion history", "trash", "log"],
};
export const USER_MANAGEMENT_ITEM: NavItem = {
  href: "/settings/users", label: "User Management", icon: UserCog,
  keywords: ["users", "team", "accounts", "add user", "remove user", "access", "staff", "mfa", "two-factor"],
};

/** Sidebar groups for this user: the Owner also sees the Deleted Students Log under Admin. */
export function navGroupsFor(isOwner: boolean): NavGroup[] {
  if (!isOwner) return NAV_GROUPS;
  return NAV_GROUPS.map((g) => (g.label === "Admin" ? { ...g, items: [...g.items, DELETED_STUDENTS_ITEM] } : g));
}

/** Settings sections (`/settings?tab=…`); Forex Calculator and Refunds live here instead of the sidebar. */
export const SETTINGS_TABS = [
  { value: "general", label: "General settings" },
  { value: "documents", label: "Document Templates" },
  { value: "forex", label: "Forex Calculator" },
  { value: "refunds", label: "Refunds" },
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number]["value"];
export const settingsTab = (v: unknown): SettingsTab => SETTINGS_TABS.find((t) => t.value === v)?.value ?? "general";

/** Pages reachable outside the sidebar (brand logo / Settings tabs) — still listed in the command palette. */
export const EXTRA_PAGES: NavItem[] = [
  { href: "/", label: "Command Center", icon: LayoutDashboard, keywords: ["home", "dashboard", "overview"] },
  { href: "/settings?tab=refunds", label: "Refunds", icon: Undo2, keywords: ["refund", "register"] },
  { href: "/settings?tab=forex", label: "Forex Calculator", icon: ArrowLeftRight, keywords: ["currency", "exchange", "rate", "fx", "convert", "usd", "inr"] },
];

export const DASHBOARD_TABS = [
  { value: "overview", label: "Overview" },
  { value: "interviews", label: "Interviews" },
  { value: "documents", label: "Documents" },
  { value: "eqe", label: "EQE" },
] as const;
export type DashboardTab = (typeof DASHBOARD_TABS)[number]["value"];

export function isDashboardTab(v: unknown): v is DashboardTab {
  return typeof v === "string" && DASHBOARD_TABS.some((t) => t.value === v);
}


export function isActiveItem(item: NavItem, pathname: string, search?: URLSearchParams | null) {
  const [path, query] = item.href.split("?");
  // Query-addressed sub-pages (`/settings?tab=forex`) are active only on their own tab ("general" = no tab).
  if (query !== undefined) {
    const want = new URLSearchParams(query).get("tab");
    return pathname === path && settingsTab(search?.get("tab")) === want;
  }
  if (item.except && (pathname === item.except || pathname.startsWith(`${item.except}/`))) return false;
  return pathname === path || pathname.startsWith(`${path}/`);
}

const SETTINGS_TAB_ICONS: Record<SettingsTab, LucideIcon> = { general: SlidersHorizontal, documents: FileText, forex: ArrowLeftRight, refunds: Undo2 };

/**
 * Mobile / tablet navigation drawer (< lg): Command Center first, every section with its sub-pages, the Settings tabs
 * folded under Settings, and (Owner) User Management as its own row. Built from NAV_GROUPS so the two never drift.
 */
export function mobileNavGroupsFor(isOwner: boolean): NavGroup[] {
  return navGroupsFor(isOwner).map((group, index) => ({
    label: group.label,
    items: [
      ...(index === 0 ? [EXTRA_PAGES[0]] : []),
      ...group.items.flatMap((item): NavItem[] =>
        item.href === "/settings"
          ? [
              {
                ...item, folded: true, except: USER_MANAGEMENT_ITEM.href,
                children: SETTINGS_TABS.map((t) => ({ href: `/settings?tab=${t.value}`, label: t.label, icon: SETTINGS_TAB_ICONS[t.value] })),
              },
              ...(isOwner ? [USER_MANAGEMENT_ITEM] : []),
            ]
          : [item],
      ),
    ],
  }));
}
export const MOBILE_NAV_GROUPS: NavGroup[] = mobileNavGroupsFor(false);

/** ⌘K "Go to" list for this user (Owner adds User Management + Deleted Students Log). */
export function paletteNavItems(isOwner: boolean): NavItem[] {
  return [
    EXTRA_PAGES[0],
    ...navGroupsFor(isOwner).flatMap((g) => flatNavItems(g.items)),
    ...EXTRA_PAGES.slice(1),
    ...(isOwner ? [USER_MANAGEMENT_ITEM] : []),
  ];
}

/** Every navigable page (parents, then their sub-pages) — for the command palette. */
export const flatNavItems = (items: NavItem[]): NavItem[] => items.flatMap((item) => [item, ...(item.children ?? [])]);

/** Contextual breadcrumb for the command bar. */
export function crumbsFor(pathname: string): { label: string; href?: string }[] {
  if (pathname === "/visa") return [{ label: "Visa Management" }];
  if (pathname === "/visa/departure") return [{ label: "Visa Management", href: "/visa" }, { label: "Departure" }];
  if (pathname === "/finance") return [{ label: "Finance" }];
  if (pathname === "/finance/logs") return [{ label: "Finance", href: "/finance" }, { label: "Payment Logs" }];
  if (pathname === "/settings/users") return [{ label: "Settings & Fees", href: "/settings" }, { label: "User Management" }];
  if (pathname.startsWith("/settings")) return [{ label: "Settings & Fees" }];
  if (pathname === "/deleted-students") return [{ label: "Deleted Students Log" }];
  if (pathname.startsWith("/students")) {
    const parts = pathname.split("/").filter(Boolean);
    if (parts[1]) return [{ label: "Students", href: "/students" }, { label: "Student Profile" }];
    return [{ label: "Students" }];
  }
  return [{ label: "Travco Ops" }];
}
