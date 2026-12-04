import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-8 w-[460px] max-w-full rounded-lg" />
        <Skeleton className="h-6 w-40 rounded-full" />
      </div>
      <Skeleton className="h-9 w-full rounded-lg" />
      <div className="rounded-xl border border-line bg-surface p-3">
        {Array.from({ length: 10 }, (_, i) => <Skeleton key={i} className="mb-2 h-9 w-full last:mb-0" />)}
      </div>
    </div>
  );
}
