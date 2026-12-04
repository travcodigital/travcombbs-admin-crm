"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

/**
 * Click-to-copy chip for student IDs, passport numbers, phones, UUIDs.
 * Truncates safely and exposes the full value via title + aria-label.
 */
export function CopyableChip({
  value,
  label,
  display,
  mono = true,
  maxWidth = "16rem",
  wrap = false,
  className,
}: {
  value: string;
  label?: string;
  display?: string;
  mono?: boolean;
  maxWidth?: string;
  /** Wrap long values (emails) instead of truncating. */
  wrap?: boolean;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  async function copy(e: MouseEvent) {
    e.stopPropagation(); // safe inside clickable table rows
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success(`${label ?? "Value"} copied`, { description: value, duration: 1800 });
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1400);
    } catch {
      toast.error("Clipboard unavailable");
    }
  }

  return (
    <button
      type="button"
      onClick={copy}
      title={`${value} — click to copy`}
      aria-label={`Copy ${label ?? "value"} ${value}`}
      className={cn(
        wrap ? "group inline-flex min-h-6 min-w-0 items-start py-0.5 text-left" : "group inline-flex h-6 min-w-0 items-center",
        " gap-1.5 rounded-md border border-line bg-subtle pl-2 pr-1.5 text-[12px] text-ink-2 transition-colors duration-150",
        "hover:border-line-strong hover:bg-surface hover:text-ink",
        className,
      )}
      style={{ maxWidth }}
    >
      <span className={cn("min-w-0", wrap ? "break-all" : "truncate", mono && "figure")}>{display ?? value}</span>
      <span className="grid size-4 shrink-0 place-items-center text-ink-4 transition-colors group-hover:text-ink-2">
        {copied ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3" />}
      </span>
    </button>
  );
}
