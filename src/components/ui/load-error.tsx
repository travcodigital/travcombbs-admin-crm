"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { CircleAlert, RefreshCw } from "lucide-react";
import { Button } from "./button";
import { EmptyState } from "./empty-state";

/**
 * A read failed. Always distinct from an empty list: says the records are safe and offers Retry (re-reads the page on
 * the server). `onRetry` = an error boundary's own retry. `detail` is the technical reason, kept small.
 */
export function LoadError({ title, detail, onRetry }: { title: string; detail?: string | null; onRetry?: () => void }) {
  const router = useRouter();
  const [retrying, start] = useTransition();
  return (
    <div role="alert" data-load-error className="rounded-xl border border-line bg-surface">
      <EmptyState
        icon={<CircleAlert />}
        title={title}
        description={<>
          This is a temporary loading problem. No records were changed or removed.
          {detail ? <span className="mt-1.5 block break-words text-[11.5px] text-ink-4">{detail}</span> : null}
        </>}
        action={
          <Button variant="secondary" size="sm" className="max-sm:h-10" disabled={retrying} onClick={() => (onRetry ? start(onRetry) : start(() => router.refresh()))}>
            <RefreshCw className={retrying ? "animate-spin" : undefined} /> {retrying ? "Retrying…" : "Retry"}
          </Button>
        }
      />
    </div>
  );
}
