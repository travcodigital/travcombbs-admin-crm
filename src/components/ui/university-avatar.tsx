import { cn } from "@/lib/utils";

const PALETTES = [
  "from-blue-500 to-indigo-700",
  "from-emerald-400 to-teal-600",
  "from-violet-500 to-purple-700",
  "from-amber-400 to-orange-600",
  "from-rose-400 to-pink-600",
  "from-cyan-400 to-sky-600",
  "from-red-500 to-rose-800",
  "from-sky-500 to-blue-800",
  "from-fuchsia-500 to-violet-800",
];
/** Curated crests: SEU blue · Avicenna emerald · East-West violet · DTMU crimson · TSMU navy · TMA magenta. */
const BY_CODE: Record<string, number> = { seu: 0, avicenna: 1, av: 1, ewu: 2, ew: 2, eastwest: 2, dtmu: 6, tsmu: 7, tma: 8 };

function hash(s: string) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}

function monogram(code: string, shortName: string) {
  const c = code.replace(/[^a-z]/gi, "");
  if (c.length > 0 && c.length <= 4) return c.toUpperCase();
  const words = shortName.split(/[\s-]+/).filter(Boolean);
  return (words.length > 1 ? words.map((w) => w[0]).join("") : shortName).slice(0, 2).toUpperCase();
}

/** Framed logo when one exists; otherwise a deterministic gradient crest with shield motif + monogram. */
export function UniversityAvatar({ code, shortName, logoUrl, className }: { code: string; shortName: string; logoUrl?: string | null; className?: string }) {
  if (logoUrl) {
    return (
      <span className={cn("grid size-12 shrink-0 place-items-center overflow-hidden rounded-2xl bg-white p-1.5 shadow-sm ring-1 ring-slate-900/[0.06]", className)}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={logoUrl} alt="" className="size-full object-contain" />
      </span>
    );
  }
  const key = code.toLowerCase();
  const palette = PALETTES[BY_CODE[key] ?? hash(key) % PALETTES.length];
  const mono = monogram(code, shortName);
  return (
    <span
      className={cn(
        "relative grid size-12 shrink-0 place-items-center overflow-hidden rounded-2xl bg-gradient-to-br text-white shadow-[0_6px_14px_-6px_rgba(30,41,59,0.55)] ring-1 ring-inset ring-white/30",
        palette,
        className,
      )}
    >
      <svg aria-hidden viewBox="0 0 48 48" className="absolute inset-0 size-full text-white opacity-[0.16]" fill="currentColor">
        <path d="M24 5 8 11v11c0 10 6.5 17.5 16 21 9.5-3.5 16-11 16-21V11L24 5Z" />
      </svg>
      <span className="absolute inset-x-0 top-0 h-1/2 bg-gradient-to-b from-white/25 to-transparent" />
      <span className={cn("relative font-bold tracking-tight drop-shadow-sm", mono.length > 3 ? "text-[11.5px]" : mono.length > 2 ? "text-[13px]" : "text-[15px]")}>{mono}</span>
    </span>
  );
}
