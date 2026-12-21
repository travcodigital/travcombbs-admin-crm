import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Flat white card: 1px hairline, no shadow. */
export function Card({ className, ...props }: ComponentProps<"section">) {
  return <section className={cn("min-w-0 rounded-xl border border-line bg-surface shadow-card", className)} {...props} />;
}

export function CardHeader({
  title,
  description,
  icon,
  action,
  meta,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  meta?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("flex min-h-[52px] items-center gap-3 max-sm:items-start border-b border-line-soft px-4 py-3", className)}>
      {icon ? (
        <span className="grid size-7 shrink-0 place-items-center rounded-md border border-line bg-surface text-ink-3 [&_svg]:size-[15px]">
          {icon}
        </span>
      ) : null}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="truncate text-[14px] font-semibold text-ink">{title}</h2>
          {meta}
        </div>
        {description ? <p className="mt-0.5 truncate text-[12.5px] max-sm:whitespace-normal max-sm:leading-[18px] text-ink-3">{description}</p> : null}
      </div>
      {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
    </header>
  );
}

export function CardBody({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("px-4 py-3", className)} {...props} />;
}

export function CardFooter({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex items-center gap-2 border-t border-line-soft px-4 py-2.5", className)} {...props} />;
}
