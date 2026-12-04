import {
  ArrowLeftRight,
  Sheet,
  GraduationCap,
  LayoutDashboard,
  Settings2,
  Stamp,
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
  /** Nested sub-pages, shown under the item while its section is open. */
  children?: NavItem[];
};
export type NavGroup = { label: string; items: NavItem[] };

export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Workspace",
    items: [
      { href: "/", label: "Command Center", icon: LayoutDashboard, keywords: ["home", "dashboard", "overview"] },
      { href: "/students", label: "Students", icon: GraduationCap, keywords: ["admissions", "pipeline", "management"] },
      { href: "/visa", label: "Visa Management", icon: Stamp, keywords: ["visa", "embassy", "application", "approval", "documents", "journey"] },
      { href: "/finance", label: "Finance", icon: Wallet, count: "payments", keywords: ["payments", "fees", "verify", "receipts", "collections"],
        children: [
          { href: "/finance/master", label: "Finance Master", icon: Sheet, keywords: ["master sheet", "apf", "instalment", "second instalment", "hostel", "trc", "documentation", "personal expenses", "fee register"] },
        ],
      },
      { href: "/refunds", label: "Refunds", icon: Undo2, count: "refunds" },
      { href: "/forex", label: "Forex Calculator", icon: ArrowLeftRight, keywords: ["currency", "exchange", "rate", "fx", "convert", "usd", "inr"] },
    ],
  },
  {
    label: "Admin",
    items: [{ href: "/settings", label: "Settings & Fees", icon: Settings2, keywords: ["templates", "universities", "roles"] }],
  },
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


export function isActiveItem(item: NavItem, pathname: string) {
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}

/** Every navigable page (parents, then their sub-pages) — for the command palette. */
export const flatNavItems = (items: NavItem[]): NavItem[] => items.flatMap((item) => [item, ...(item.children ?? [])]);

/** Contextual breadcrumb for the command bar. */
export function crumbsFor(pathname: string): { label: string; href?: string }[] {
  if (pathname === "/visa") return [{ label: "Visa Management" }];
  if (pathname === "/finance") return [{ label: "Finance" }];
  if (pathname === "/finance/master") return [{ label: "Finance", href: "/finance" }, { label: "Finance Master" }];
  if (pathname === "/refunds") return [{ label: "Refunds" }];
  if (pathname === "/forex") return [{ label: "Forex Calculator" }];
  if (pathname.startsWith("/settings")) return [{ label: "Settings & Fees" }];
  if (pathname.startsWith("/students")) {
    const parts = pathname.split("/").filter(Boolean);
    if (parts[1]) return [{ label: "Students", href: "/students" }, { label: "Student Profile" }];
    return [{ label: "Students" }];
  }
  return [{ label: "Travco Ops" }];
}
