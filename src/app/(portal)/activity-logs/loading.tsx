import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading">
      <div className="space-y-1.5">
        <Skeleton className="h-7 w-40 max-sm:hidden" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <div className="flex gap-2 overflow-hidden">
        {["w-16", "w-32", "w-36", "w-40", "w-36", "w-28", "w-28"].map((w, i) => <Skeleton key={i} className={`h-9 shrink-0 rounded-full sm:h-8 ${w}`} />)}
      </div>
      <div className="flex gap-2">
        <Skeleton className="h-10 flex-1 rounded-lg sm:h-9 lg:w-72 lg:flex-none" />
        <Skeleton className="h-10 w-24 rounded-lg sm:h-9 lg:w-56" />
        <Skeleton className="hidden h-9 w-80 rounded-lg lg:block" />
      </div>
      <div className="rounded-xl border border-line bg-surface p-4">
        <div className="space-y-2">
          {Array.from({ length: 10 }, (_, i) => <Skeleton key={i} className="h-12 w-full" />)}
        </div>
      </div>
    </div>
  );
}
