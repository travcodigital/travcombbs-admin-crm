import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-8 w-full max-w-[420px] rounded-lg" />
      <div className="grid grid-cols-1 gap-2.5 min-[375px]:grid-cols-2 sm:gap-4 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-28 rounded-xl sm:h-32" />
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-[7fr_5fr]">
        {Array.from({ length: 2 }, (_, i) => (
          <div key={i} className="h-60 rounded-xl border border-line p-4">
            <Skeleton className="h-4 w-44 max-w-full" />
            <div className="mt-4 space-y-2">
              {Array.from({ length: 4 }, (_, j) => (
                <Skeleton key={j} className="h-9 w-full" />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
