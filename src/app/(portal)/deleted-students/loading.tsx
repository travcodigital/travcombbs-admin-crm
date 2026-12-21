import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading">
      <div className="space-y-1.5">
        <Skeleton className="h-7 w-56 max-sm:hidden" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <div className="grid gap-2 sm:grid-cols-2 lg:flex">
        <Skeleton className="h-10 rounded-lg sm:col-span-2 sm:h-9 lg:w-72" />
        <Skeleton className="hidden h-9 rounded-lg sm:block lg:w-56" />
        <Skeleton className="hidden h-9 rounded-lg sm:block lg:w-80" />
      </div>
      <div className="rounded-xl border border-line bg-surface p-4">
        <div className="space-y-2">
          {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-11 w-full" />)}
        </div>
      </div>
    </div>
  );
}
