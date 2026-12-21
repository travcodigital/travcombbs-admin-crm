import { Skeleton } from "@/components/ui/skeleton";

/** Mirrors the Students hub: title + Enroll, 4 KPI tiles, filter toolbar, then table rows (md+) / cards (phones). */
export default function Loading() {
  return (
    <div className="space-y-3 sm:space-y-2.5" aria-busy="true" aria-label="Loading students">
      <div className="flex gap-2 sm:hidden"><Skeleton className="h-10 flex-1 rounded-lg" /><Skeleton className="size-10 rounded-lg" /><Skeleton className="h-10 w-24 rounded-lg" /></div>
      <Skeleton className="h-[66px] rounded-xl sm:hidden" />
      <div className="hidden items-center justify-between gap-3 sm:flex">
        <Skeleton className="h-6 w-full max-w-56" />
        <Skeleton className="h-10 w-28 shrink-0 rounded-full sm:h-9 sm:w-36" />
      </div>
      <div className="hidden grid-cols-2 gap-2.5 sm:grid lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-[60px] rounded-xl" />
        ))}
      </div>
      <div className="hidden flex-wrap gap-2 sm:flex">
        <Skeleton className="h-10 w-full rounded-xl sm:h-9 sm:w-52" />
        {Array.from({ length: 3 }, (_, i) => (
          <Skeleton key={i} className="h-10 min-w-0 flex-1 basis-32 rounded-xl sm:h-9 sm:max-w-40" />
        ))}
      </div>
      <div className="overflow-hidden rounded-2xl bg-white ring-1 ring-slate-900/[0.05]">
        <Skeleton className="hidden h-10 rounded-none md:block" />
        <div className="divide-y divide-slate-100">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="space-y-2 px-3.5 py-3 md:flex md:items-center md:gap-4 md:space-y-0 md:px-4">
              <Skeleton className="h-4 w-40 max-w-full" />
              <Skeleton className="h-3 w-56 max-w-full md:flex-1" />
              <Skeleton className="h-6 w-32 max-w-full rounded-lg" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
