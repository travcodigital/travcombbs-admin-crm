import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading student" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 max-w-full space-y-2"><Skeleton className="h-6 w-56 max-w-full sm:w-72" /><Skeleton className="h-4 w-96 max-w-full" /></div>
        <Skeleton className="h-10 w-full rounded-full sm:h-9 sm:w-[560px] sm:max-w-full" />
      </div>
      <div className="grid gap-3 sm:gap-5 md:grid-cols-2 xl:grid-cols-12">
        {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28 rounded-2xl sm:h-36 xl:col-span-3" />)}
        <Skeleton className="h-52 rounded-2xl md:col-span-2 xl:col-span-8" />
        <Skeleton className="h-52 rounded-2xl md:col-span-2 xl:col-span-4" />
        {Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-64 rounded-2xl xl:col-span-4" />)}
      </div>
    </div>
  );
}
