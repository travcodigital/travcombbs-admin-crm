"use client";

import { useEffect, useEffectEvent, useId, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { pushOverlay } from "./overlay-stack";

const noop = () => () => {};

/**
 * Centered dialog (sm+) / bottom sheet (< 640px): Esc / overlay closes, focus moves in and is restored, body scroll
 * locked. The header (close always visible) and footer never scroll; only the body does, capped to the viewport.
 */
export function Modal({
  open,
  onClose,
  title,
  description,
  footer,
  size = "md",
  className,
  bodyClassName,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg" | "xl";
  /** Panel overrides (e.g. rounded-2xl). */
  className?: string;
  /** Scrollable body overrides (e.g. a canvas-tinted body for bento forms). */
  bodyClassName?: string;
  children: ReactNode;
}) {
  const mounted = useSyncExternalStore(noop, () => true, () => false);
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();

  // The open/close lifecycle (focus capture, scroll lock, focus restore) must depend on `open` ONLY. Callers
  // pass inline `onClose` arrows, so depending on its identity re-ran this effect on every parent render: the
  // cleanup restored focus to the trigger and the setup re-focused the first field, so a text input lost focus
  // after each keystroke. useEffectEvent always calls the latest onClose without being a dependency.
  const requestClose = useEffectEvent(() => onClose());
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const layer = pushOverlay();
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    const t = setTimeout(() => (ref.current?.querySelector<HTMLElement>("textarea,input,button:not([data-close])") ?? ref.current)?.focus(), 10);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && layer.isTop()) {
        e.stopPropagation();
        requestClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(t);
      layer.pop();
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      prev?.focus?.();
    };
  }, [open]);

  if (!mounted || !open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center pt-[max(1rem,env(safe-area-inset-top))] sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-slate-950/30 backdrop-blur-[3px] max-sm:bg-slate-950/45 animate-fade-in" onClick={onClose} />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cn(
          "relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-xl border border-line max-sm:rounded-t-2xl max-sm:rounded-b-none max-sm:border-x-0 max-sm:border-b-0 sm:max-h-[calc(100dvh-2rem)] bg-surface shadow-card shadow-overlay outline-none animate-pop-in",
          size === "sm" && "max-w-md",
          size === "md" && "max-w-lg",
          size === "lg" && "max-w-4xl",
          size === "xl" && "max-w-5xl",
          className,
        )}
      >
        <header className="flex shrink-0 items-start gap-3 border-b border-line-soft px-4 py-3 sm:px-5 sm:py-4">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="truncate text-[16px] sm:text-[15px] font-semibold text-ink">
              {title}
            </h2>
            {description ? <p className="mt-0.5 text-[12.5px] text-ink-3">{description}</p> : null}
          </div>
          <button data-close type="button" onClick={onClose} aria-label="Close" className="-my-1 -mr-2 grid size-10 sm:-mr-1.5 sm:mb-0 shrink-0 place-items-center rounded-lg text-ink-3 hover:bg-subtle hover:text-ink sm:mt-0 sm:size-8">
            <X className="size-4" />
          </button>
        </header>
        <div className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5", bodyClassName)}>{children}</div>
        {footer ? <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line-soft px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5 sm:pb-3">{footer}</footer> : null}
      </div>
    </div>,
    document.body,
  );
}
