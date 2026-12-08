import { Skeleton } from "@/components/ui/skeleton";

/** Shared by /finance and /finance/logs (the Finance header + sub-nav stay rendered by the layout). */
export default function Loading() {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Skeleton className="h-8 w-[380px] max-w-full rounded-lg" />
        <div className="flex gap-2"><Skeleton className="h-8 w-20 rounded-lg" /><Skeleton className="h-8 w-20 rounded-lg" /></div>
      </div>
      <div className="rounded-xl border border-slate-200/80 bg-white p-3 shadow-card">
        {Array.from({ length: 10 }, (_, i) => <Skeleton key={i} className="mb-2 h-9 w-full last:mb-0" />)}
      </div>
    </div>
  );
}
