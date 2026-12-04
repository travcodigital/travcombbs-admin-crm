import { cn, humanize } from "@/lib/utils";

export type BadgeTone = "emerald" | "amber" | "rose" | "slate" | "blue" | "violet";

const TONES: Record<BadgeTone, { pill: string; dot: string }> = {
  emerald: { pill: "border-emerald-200 bg-emerald-50 text-emerald-700", dot: "bg-emerald-500" },
  amber: { pill: "border-amber-200 bg-amber-50 text-amber-800", dot: "bg-amber-500" },
  rose: { pill: "border-rose-200 bg-rose-50 text-rose-700", dot: "bg-rose-500" },
  slate: { pill: "border-line bg-subtle text-ink-2", dot: "bg-ink-4" },
  blue: { pill: "border-blue-200 bg-accent-tint text-accent-hover", dot: "bg-accent" },
  violet: { pill: "border-violet-200 bg-violet-50 text-violet-700", dot: "bg-violet-500" },
};

/**
 * Canonical enum -> (tone, label) map for every workflow status in the DB.
 * Emerald = approved/paid · Amber = action/in review/partial · Rose = rejected ·
 * Slate = locked/pending · Blue = in progress.
 */
const STATUS_MAP: Record<string, { tone: BadgeTone; label?: string }> = {
  locked: { tone: "slate" },
  pending_upload: { tone: "slate", label: "Upload Pending" },
  uploaded: { tone: "amber", label: "Awaiting Review" },
  in_review: { tone: "amber", label: "In Review" },
  approved: { tone: "emerald" },
  rejected: { tone: "rose" },
  pending: { tone: "amber", label: "Action Required" },
  in_progress: { tone: "blue", label: "In Progress" },
  completed: { tone: "emerald" },
  not_applicable: { tone: "slate", label: "N/A" },
  not_started: { tone: "slate", label: "Not Started" },
  due: { tone: "amber" },
  partially_paid: { tone: "amber", label: "Partial" },
  paid: { tone: "emerald" },
  fully_paid: { tone: "emerald", label: "Fully Paid" },
  gate0_pending: { tone: "amber", label: "Pending Activation" },
  waived: { tone: "slate" },
  pending_verification: { tone: "amber", label: "Awaiting Verification" },
  verified: { tone: "emerald" },
  logged: { tone: "amber", label: "Logged" },
  confirmed: { tone: "emerald", label: "Confirmed" },
  active: { tone: "blue" },
  on_hold: { tone: "amber", label: "On Hold" },
  refunded: { tone: "rose", label: "Refunded" },
  withdrawn: { tone: "rose" },
  scheduled: { tone: "violet" },
  no_show: { tone: "rose", label: "No Show" },
  cancelled: { tone: "slate" },
  inactive: { tone: "slate" },
};

export function StatusBadge({
  status,
  tone,
  label,
  dot = true,
  size = "sm",
  className,
}: {
  status?: string;
  tone?: BadgeTone;
  label?: string;
  dot?: boolean;
  size?: "xs" | "sm";
  className?: string;
}) {
  const mapped = status ? STATUS_MAP[status] : undefined;
  const t = TONES[tone ?? mapped?.tone ?? "slate"];
  const text = label ?? mapped?.label ?? (status ? humanize(status) : "");

  return (
    <span
      title={text}
      className={cn(
        "inline-flex max-w-full shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border font-medium",
        size === "xs" ? "h-5 px-1.5 text-[11px]" : "h-[22px] px-2 text-[12px]",
        t.pill,
        className,
      )}
    >
      {dot ? <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", t.dot)} /> : null}
      <span className="truncate">{text}</span>
    </span>
  );
}

/** Small solid count pill (e.g. red "3" next to a card title). */
export function CountPill({ count, tone = "slate", className }: { count: number; tone?: "rose" | "slate" | "blue" | "amber"; className?: string }) {
  return (
    <span
      className={cn(
        "tabular inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold",
        tone === "rose" && "bg-rose-50 text-crimson ring-1 ring-inset ring-rose-200",
        tone === "slate" && "bg-subtle text-ink-2 ring-1 ring-inset ring-line",
        tone === "blue" && "bg-accent-tint text-accent-hover ring-1 ring-inset ring-blue-200",
        tone === "amber" && "bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200",
        className,
      )}
    >
      {count}
    </span>
  );
}
