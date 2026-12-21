import type React from "react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Cockpit layout primitives shared by every Student Profile tab. Cards come from `ui/card`
 * (`Card` + `CardHeader`). These cover the denser pieces inside them: labelled sections,
 * key-value grids, and two-column settings rows.
 */

/** Labelled block inside a card. Siblings are separated by hairlines via the parent's `divide-y`. */
export function Section({
  title,
  description,
  icon,
  action,
  className,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn("min-w-0 px-4 py-3.5", className)}>
      <header className="mb-2.5 flex min-h-7 items-center gap-2">
        {icon ? <span className="grid size-5 shrink-0 place-items-center text-ink-4 [&_svg]:size-[15px]">{icon}</span> : null}
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[13px] font-semibold text-ink">{title}</h3>
          {description ? <p className="truncate text-[12px] text-ink-3">{description}</p> : null}
        </div>
        {action ? <div className="flex shrink-0 items-center gap-1.5">{action}</div> : null}
      </header>
      {children}
    </section>
  );
}

/** Responsive key-value grid: 1 → 2 → 3 columns based on the card's own width. */
export function KeyValueGrid({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className="@container">
      <dl className={cn("grid grid-cols-1 gap-x-6 gap-y-3 @[19rem]:grid-cols-2 @[34rem]:grid-cols-3", className)}>{children}</dl>
    </div>
  );
}

export function KeyValue({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="text-[11px] font-medium uppercase leading-4 tracking-[0.05em] text-ink-4 max-sm:text-[12.5px] max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-3">{label}</dt>
      <dd className="mt-1 min-w-0 break-words text-[13px] leading-5 text-ink [overflow-wrap:anywhere]">
        {children ?? <span className="text-ink-4">—</span>}
      </dd>
    </div>
  );
}

/** Settings-style row: label + description on the left, controls on the right (stacks on narrow widths). */
export function SettingRow({
  title,
  description,
  aside,
  children,
  tone = "default",
}: {
  title: ReactNode;
  description?: ReactNode;
  aside?: ReactNode;
  children?: ReactNode;
  tone?: "default" | "danger";
}) {
  return (
    <div className="@container">
      <div className="grid gap-3 px-4 py-4 sm:px-5 @[36rem]:grid-cols-[11.5rem_minmax(0,1fr)] @[36rem]:gap-6">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className={cn("text-[13px] font-semibold", tone === "danger" ? "text-rose-700" : "text-ink")}>{title}</h3>
            {aside}
          </div>
          {description ? <p className="mt-0.5 text-[12px] leading-[18px] text-ink-3">{description}</p> : null}
        </div>
        <div className="min-w-0">{children}</div>
      </div>
    </div>
  );
}

/** Thin progress bar (role=progressbar) used by the rail, Documents and Travel & Visa. */
export function ProgressBar({ value, label, tone = "accent", className }: { value: number; label: string; tone?: "accent" | "emerald"; className?: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className={cn("h-1 overflow-hidden rounded-full bg-subtle", className)}>
      <div className={cn("h-full rounded-full transition-[width] duration-500", tone === "emerald" || pct === 100 ? "bg-emerald-500" : "bg-accent")} style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Soft bento surface used by every Student Profile view. */
export const bento = "min-w-0 rounded-2xl bg-white shadow-[0_4px_24px_rgba(15,23,42,0.05)] ring-1 ring-slate-900/[0.04] max-sm:shadow-card max-sm:ring-0";

export function BentoCard({ className, ...props }: React.ComponentProps<"section">) {
  return <section className={cn(bento, className)} {...props} />;
}

/** Bento card header (Payments / Activity / Settings): pastel icon tile, title, description, meta and action. */
export function BentoHeader({ icon, tone = "bg-blue-100 text-blue-600", title, description, meta, action, className }: {
  icon?: ReactNode; tone?: string; title: ReactNode; description?: ReactNode; meta?: ReactNode; action?: ReactNode; className?: string;
}) {
  return (
    <header className={cn("flex flex-wrap items-start gap-3 border-b border-slate-100 px-4 py-3.5 sm:px-5 sm:py-4", className)}>
      {icon ? <span className={cn("grid size-9 shrink-0 place-items-center rounded-xl max-sm:hidden sm:size-10 [&_svg]:size-5", tone)}>{icon}</span> : null}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
          {meta}
        </div>
        {description ? <p className="mt-0.5 text-[12.5px] text-ink-3">{description}</p> : null}
      </div>
      {action ? <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2 max-sm:w-full max-sm:[&>*]:h-10 max-sm:[&>*]:flex-1 max-sm:[&>*]:basis-[calc(50%-0.25rem)] max-sm:[&>*]:justify-center max-sm:[&>*]:text-[13.5px]">{action}</div> : null}
    </header>
  );
}
