import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading visa management" className="space-y-3 sm:space-y-2">
      <div className="flex gap-2 sm:hidden"><Skeleton className="h-10 flex-1 rounded-lg" /><Skeleton className="h-10 w-24 rounded-lg" /></div>
      <div className="hidden flex-wrap items-center gap-2 sm:flex">
        <Skeleton className="h-10 w-full rounded-lg sm:h-8 sm:w-64" />
        {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-10 w-24 rounded-lg sm:h-8" />)}
        <Skeleton className="ml-auto h-4 w-28" />
      </div>
      <div className="divide-y divide-slate-100 rounded-xl bg-white shadow-card ring-1 ring-slate-900/[0.04]">
        <div className="flex gap-2 overflow-hidden px-3 py-2">
          {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-7 w-24 shrink-0 rounded-full" />)}
        </div>
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="flex items-center gap-4 px-4 py-2.5">
            <Skeleton className="size-8 shrink-0 rounded-full" /><Skeleton className="h-8 w-40 max-md:flex-1" />
            <Skeleton className="h-8 w-36 max-md:hidden" /><Skeleton className="h-4 w-48 max-md:hidden" />
            <Skeleton className="ml-auto h-4 w-10 max-md:hidden" /><Skeleton className="h-5 w-20 shrink-0 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
