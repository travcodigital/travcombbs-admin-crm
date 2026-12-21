import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading departures" className="space-y-2 max-sm:space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Skeleton className="h-10 w-full rounded-lg sm:h-8 sm:w-72" />
        <Skeleton className="h-8 w-36 rounded-lg" />
        <Skeleton className="ml-auto h-4 w-32" />
      </div>
      {Array.from({ length: 3 }, (_, g) => (
        <div key={g} className="divide-y divide-slate-100 rounded-xl bg-white shadow-card ring-1 ring-slate-900/[0.04]">
          <div className="flex flex-wrap items-center gap-3 px-4 py-2.5">
            <Skeleton className="h-5 w-24" /><Skeleton className="h-5 w-40 max-w-full" /><Skeleton className="h-4 w-48 max-w-full" />
            <Skeleton className="ml-auto h-8 w-48 rounded-lg max-sm:ml-0 max-sm:w-full" />
          </div>
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="flex items-center gap-4 px-4 py-2">
              <Skeleton className="h-4 w-40 max-md:flex-1" /><Skeleton className="h-4 w-24 shrink-0" />
              <Skeleton className="h-4 w-28 max-md:hidden" /><Skeleton className="h-4 w-full max-w-sm max-md:hidden" />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
