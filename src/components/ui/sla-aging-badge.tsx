import { Clock } from "lucide-react";
import { cn, daysSince } from "@/lib/utils";

/** SLA aging: <3d slate · 3–6d amber · 7+d rose. */
export function slaTone(days: number) {
  if (days >= 7) return "rose" as const;
  if (days >= 3) return "amber" as const;
  return "slate" as const;
}

const STYLES = {
  slate: "border-line bg-subtle text-ink-2",
  amber: "border-amber-200 bg-amber-50 text-amber-800",
  rose: "border-rose-200 bg-rose-50 text-rose-700",
};

export function SlaAgingBadge({
  days,
  since,
  now,
  label,
  className,
}: {
  days?: number;
  since?: string | null;
  /** Reference time (pass the server's generated_at to keep SSR/CSR identical). */
  now?: Date;
  label?: string;
  className?: string;
}) {
  const d = days ?? daysSince(since, now);
  const tone = slaTone(d);
  return (
    <span
      title={`${label ?? "Pending"} ${d} day${d === 1 ? "" : "s"}`}
      className={cn(
        "inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full border px-2 text-[12px] font-medium",
        STYLES[tone],
        className,
      )}
    >
      <Clock aria-hidden className="size-3" />
      <span className="tabular">{d === 0 ? "<1d" : `${d}d`}</span>
    </span>
  );
}
