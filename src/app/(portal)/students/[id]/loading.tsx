import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading student" className="space-y-3">
      {/* Phones: same shape as the profile (flat header, tab strip, list panels). */}
      <div className="-mx-4 -mt-4 border-b border-line bg-white sm:hidden">
        <div className="flex gap-3 px-4 pt-4">
          <Skeleton className="size-11 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-2.5"><Skeleton className="h-5 w-44" /><Skeleton className="h-3.5 w-56 max-w-full" /><Skeleton className="h-3.5 w-32" /></div>
        </div>
        <div className="flex h-11 items-center gap-5 overflow-hidden px-4 pt-2">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-4 w-16 shrink-0" />)}</div>
      </div>
      <div className="space-y-3 sm:hidden">
        <Skeleton className="h-36 rounded-2xl" />
        <div className="grid grid-cols-2 gap-3"><Skeleton className="h-28 rounded-2xl" /><Skeleton className="h-28 rounded-2xl" /></div>
        <Skeleton className="h-96 rounded-2xl" />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 max-sm:hidden">
        <div className="min-w-0 max-w-full space-y-2"><Skeleton className="h-6 w-56 max-w-full sm:w-72" /><Skeleton className="h-4 w-96 max-w-full" /></div>
        <Skeleton className="h-10 w-full rounded-full sm:h-9 sm:w-[560px] sm:max-w-full" />
      </div>
      <div className="grid gap-3 max-sm:hidden sm:gap-5 md:grid-cols-2 xl:grid-cols-12">
        {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28 rounded-2xl sm:h-36 xl:col-span-3" />)}
        <Skeleton className="h-52 rounded-2xl md:col-span-2 xl:col-span-8" />
        <Skeleton className="h-52 rounded-2xl md:col-span-2 xl:col-span-4" />
        {Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-64 rounded-2xl xl:col-span-4" />)}
      </div>
    </div>
  );
}
