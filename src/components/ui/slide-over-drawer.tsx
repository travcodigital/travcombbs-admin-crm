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
          "absolute inset-0 bg-slate-950/30 backdrop-blur-[3px] transition-opacity duration-150",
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
          "absolute inset-y-0 flex w-full flex-col bg-surface shadow-overlay outline-none transition-transform duration-150 ease-[var(--ease-snappy)]",
          side === "right" ? "right-0 border-l border-line" : "left-0 border-r border-line",
          width === "sm" && "max-w-sm",
          width === "md" && "max-w-md",
          width === "kpi" && "max-w-[520px]",
          width === "form" && "max-w-[560px]",
          width === "lg" && "max-w-2xl",
          width === "xl" && "max-w-4xl",
          open ? "translate-x-0" : side === "right" ? "translate-x-full" : "-translate-x-full",
        )}
      >
        <header className="flex items-start gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="break-words text-[15px] font-semibold text-ink">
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
            className="-mr-1.5 grid size-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-subtle hover:text-ink"
          >
            <X className="size-4" />
          </button>
        </header>
        {stickyContent}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer ? (
          <footer className="flex items-center justify-end gap-2 border-t border-line bg-canvas/60 px-5 py-3">
            {footer}
          </footer>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
