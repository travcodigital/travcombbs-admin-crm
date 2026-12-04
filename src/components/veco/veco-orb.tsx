import { cn } from "@/lib/utils";

export type VecoOrbState = "idle" | "thinking" | "speaking" | "done";
const SIZE = { xs: 20, sm: 24, lg: 32 } as const;

/** Veco mark: flat monochrome "V" badge. While thinking, a thin monochrome ring spins around it. */
export function VecoOrb({ size = "sm", state = "idle", tone = "dark", className }: { size?: keyof typeof SIZE; state?: VecoOrbState; tone?: "dark" | "light"; className?: string }) {
  const px = SIZE[size];
  return (
    <span aria-hidden data-state={state} style={{ width: px, height: px }}
      className={cn("relative inline-grid shrink-0 place-items-center rounded-md", tone === "dark" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-900", className)}>
      <svg viewBox="0 0 24 24" width={px * 0.62} height={px * 0.62} fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5.5 6.5 12 18l6.5-11.5" />
      </svg>
      {state === "thinking" ? <span className="absolute -inset-[3px] animate-spin rounded-[9px] border border-transparent border-t-slate-500 [animation-duration:0.9s]" /> : null}
    </span>
  );
}
