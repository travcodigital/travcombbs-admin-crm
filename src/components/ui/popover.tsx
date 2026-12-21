"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Minimal anchored popover: click toggles, outside click / Esc closes. Below 640px it docks as a bottom sheet (with a
 * tap-to-close backdrop) so wide panels never run off a 320–375px screen; from sm it is the anchored panel.
 */
export function Popover({
  trigger,
  children,
  align = "start",
  className,
}: {
  trigger: (props: { open: boolean; toggle: () => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: "start" | "end";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      // Portalled children (e.g. the IndianDateInput calendar) live outside `ref`; a click there is still inside.
      if (e.target instanceof Element && e.target.closest("[data-portal-panel]")) return;
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      {trigger({ open, toggle: () => setOpen((o) => !o) })}
      {open ? <div aria-hidden onMouseDown={() => setOpen(false)} className="fixed inset-0 z-40 bg-slate-950/45 animate-fade-in sm:hidden" /> : null}
      {open ? (
        <div
          className={cn(
            "absolute top-full z-40 mt-1.5 min-w-56 rounded-xl border border-line bg-surface shadow-card p-1 shadow-overlay animate-pop-in",
            align === "end" ? "right-0" : "left-0",
            className,
            "max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:rounded-b-none max-sm:rounded-t-2xl max-sm:border-x-0 max-sm:border-b-0 max-sm:pb-[max(0.5rem,env(safe-area-inset-bottom))] max-sm:top-auto max-sm:z-[45] max-sm:mt-0 max-sm:w-auto max-sm:min-w-0 max-sm:max-h-[80dvh] max-sm:overflow-y-auto max-sm:overscroll-contain",
          )}
        >
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}
