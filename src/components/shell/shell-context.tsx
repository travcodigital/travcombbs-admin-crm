"use client";

import { createContext, use, useCallback, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import type { AppRole } from "@/types/database";
import type { NavCounts } from "@/lib/nav-counts";

export type HeaderContent = {
  pathname: string;
  crumbs?: { label: string; href?: string }[];
  syncedAt?: string;
  /** Student shown on this page — Veco's page context. */
  student?: { id: string; name: string; code: string };
};

type ShellState = {
  headerContent: HeaderContent | null;
  setHeaderContent: Dispatch<SetStateAction<HeaderContent | null>>;
  enrollmentOpen: boolean;
  setEnrollmentOpen: Dispatch<SetStateAction<boolean>>;
  role: AppRole;
  /** Server-verified (database role) — navigation visibility only; Owner features re-check on the server. */
  isOwner: boolean;
  counts: NavCounts;
  commandOpen: boolean;
  setCommandOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  mobileNavOpen: boolean;
  setMobileNavOpen: (open: boolean) => void;
  toggleRail: () => void;
  vecoOpen: boolean;
  setVecoOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
};

const ShellContext = createContext<ShellState | null>(null);

export function ShellProvider({ role, isOwner = false, counts, children }: { role: AppRole; isOwner?: boolean; counts: NavCounts; children: ReactNode }) {
  const [headerContent, setHeaderContent] = useState<HeaderContent | null>(null);
  const [enrollmentOpen, setEnrollmentOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [vecoOpen, setVecoOpen] = useState(false);
  const toggleRail = useCallback(() => {
    const root = document.documentElement;
    const next = root.dataset.rail === "collapsed" ? "expanded" : "collapsed";
    root.dataset.rail = next;
    try {
      localStorage.setItem("travco.rail", next);
    } catch {
      /* storage unavailable — state still applies for this session */
    }
  }, []);
  const value = useMemo(
    () => ({ role, isOwner, counts, headerContent, setHeaderContent, enrollmentOpen, setEnrollmentOpen, commandOpen, setCommandOpen, mobileNavOpen, setMobileNavOpen, toggleRail, vecoOpen, setVecoOpen }),
    [role, isOwner, counts, headerContent, enrollmentOpen, commandOpen, mobileNavOpen, toggleRail, vecoOpen],
  );
  return <ShellContext value={value}>{children}</ShellContext>;
}

export function useShell() {
  const ctx = use(ShellContext);
  if (!ctx) throw new Error("useShell must be used inside <ShellProvider>");
  return ctx;
}
