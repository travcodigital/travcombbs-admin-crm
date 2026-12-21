"use client";

import { useEffect, useEffectEvent, useId, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { pushOverlay } from "./overlay-stack";

const noopSubscribe = () => () => {};
/** true only after hydration — avoids SSR/CSR mismatch for the portal. */
function useMounted() {
  return useSyncExternalStore(noopSubscribe, () => true, () => false);
}

const FOCUSABLE =
  'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';

/**
 * Right-side slide-over (or left, for mobile nav). Esc closes, focus is trapped
 * and restored, body scroll is locked, 150ms transitions. Stays mounted so the
 * close animation plays; `inert` removes it from the a11y tree when closed.
 */
export function SlideOverDrawer({
  open,
  onClose,
  title,
  description,
  footer,
  side = "right",
  width = "md",
  stickyContent,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  side?: "right" | "left";
  width?: "sm" | "md" | "kpi" | "form" | "lg" | "xl";
  children: ReactNode;
  stickyContent?: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();
  const mounted = useMounted();

  // The open/close lifecycle (focus capture, scroll lock, focus restore) must depend on `open` ONLY. Callers
  // pass inline `onClose` arrows, so depending on its identity re-ran this effect on every parent render: the
  // cleanup restored focus to the trigger and the setup re-focused the first field, so a text input lost focus
  // after each keystroke. useEffectEvent always calls the latest onClose without being a dependency.
  const requestClose = useEffectEvent(() => onClose());
  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const layer = pushOverlay();
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    const t = setTimeout(() => {
      const first = panelRef.current?.querySelector<HTMLElement>(FOCUSABLE);
      (first ?? panelRef.current)?.focus();
    }, 10);

    function onKey(e: KeyboardEvent) {
      // A drawer / dialog opened from inside this one handles its own keys.
      if (!layer.isTop()) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        requestClose();
        return;
      }
      if (e.key !== "Tab" || !panelRef.current) return;
      const nodes = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(t);
      layer.pop();
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      previouslyFocused?.focus?.();
    };
  }, [open]);

  if (!mounted) return null;

  return createPortal(
    <div className={cn("fixed inset-0 z-50", !open && "pointer-events-none")} inert={!open} aria-hidden={!open}>
      <div
        onClick={onClose}
        className={cn(
          "absolute inset-0 bg-slate-950/30 backdrop-blur-[3px] transition-opacity max-sm:bg-slate-950/45 duration-150",
          open ? "opacity-100" : "opacity-0",
        )}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        className={cn(
          "absolute top-0 flex h-dvh w-full max-w-full flex-col bg-surface shadow-overlay outline-none transition-transform duration-150 ease-[var(--ease-snappy)]",
          side === "right" ? "right-0 sm:border-l sm:border-line" : "left-0 sm:border-r sm:border-line",
          // Full viewport width on phones; the named widths apply from sm.
          width === "sm" && "sm:max-w-sm",
          width === "md" && "sm:max-w-md",
          width === "kpi" && "sm:max-w-[520px]",
          width === "form" && "sm:max-w-[560px]",
          width === "lg" && "sm:max-w-2xl",
          width === "xl" && "sm:max-w-4xl",
          !open && "max-lg:shadow-none",
          open ? "translate-x-0" : side === "right" ? "translate-x-full" : "-translate-x-full",
        )}
      >
        <header className="flex shrink-0 items-start gap-3 border-b border-line px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-5 sm:py-4">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="break-words text-[16px] sm:text-[15px] font-semibold text-ink">
              {title}
            </h2>
            {description ? (
              <div id={descId} className="mt-0.5 text-[13px] text-ink-3">
                {description}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close panel"
            className="-my-1 -mr-2 grid size-10 sm:-mr-1.5 sm:mb-0 shrink-0 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-subtle hover:text-ink sm:mt-0 sm:size-8"
          >
            <X className="size-4" />
          </button>
        </header>
        {stickyContent}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">{children}</div>
        {footer ? (
          <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-canvas/60 max-sm:bg-surface px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5 sm:pb-3">
            {footer}
          </footer>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
