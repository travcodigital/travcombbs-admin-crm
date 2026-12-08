import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div className="space-y-5" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-7 w-32" />
      <Skeleton className="h-9 w-full max-w-[560px] rounded-lg" />
      <div className="rounded-xl border border-line bg-surface">
        <div className="flex items-center justify-between border-b border-line-soft px-4 py-3">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-8 w-24 rounded-lg" />
        </div>
        <div className="space-y-2 p-4">
          {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-11 w-full" />)}
        </div>
      </div>
      <Skeleton className="h-24 w-full rounded-xl" />
    </div>
  );
}
