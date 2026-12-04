import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading visa management" className="space-y-3">
      <div className="h-[212px] animate-pulse rounded-2xl bg-[#131726]/90" />
      <div className="flex gap-2">
        <Skeleton className="h-8 w-64 rounded-lg" />
        {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-8 w-24 rounded-lg" />)}
      </div>
      <div className="divide-y divide-slate-100 rounded-2xl bg-white ring-1 ring-slate-900/[0.04]">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="flex items-center gap-4 px-4 py-3">
            <Skeleton className="size-8 rounded-full" /><Skeleton className="h-8 w-40" /><Skeleton className="h-8 w-36" /><Skeleton className="h-4 w-48" /><Skeleton className="ml-auto h-5 w-20 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
