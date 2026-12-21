"use client";

import { useState } from "react";
import { ArrowLeft, ChevronRight, Globe2 } from "lucide-react";
import type { CcCountry, CcUniversity, StageSlice, StatusMix } from "@/lib/command-center";
import { CountryFlag } from "@/components/ui/country-flag";
import { cn } from "@/lib/utils";
import { CC_CARD, Pill, pct, type CcScopeState } from "./cc-shared";

const MIX_SEGMENTS: { key: keyof StatusMix; label: string; bar: string }[] = [
  { key: "pendingActivation", label: "Pending Activation", bar: "bg-slate-300" },
  { key: "processing", label: "Processing", bar: "bg-blue-500" },
  { key: "onHold", label: "On Hold", bar: "bg-amber-400" },
  { key: "completed", label: "Completed", bar: "bg-emerald-500" },
  { key: "withdrawn", label: "Withdrawn", bar: "bg-slate-400" },
];

/** Partition bar of a status mix (2px surface gaps between segments). */
function MixBar({ mix, className }: { mix: StatusMix; className?: string }) {
  const parts = MIX_SEGMENTS.filter((s) => mix[s.key] > 0);
  return (
    <span className={cn("flex h-1.5 w-full gap-[2px] overflow-hidden rounded-full bg-slate-100", className)} role="img"
      aria-label={parts.map((s) => `${s.label} ${mix[s.key]}`).join(", ") || "No students"}>
      {parts.map((s) => (
        <span key={s.key} title={`${s.label}: ${mix[s.key]}`} className={cn("h-full transition-[width] duration-500 first:rounded-l-full last:rounded-r-full", s.bar)}
          style={{ width: `${(mix[s.key] / mix.total) * 100}%` }} />
      ))}
    </span>
  );
}

// ---------------------------------------------------------------- doughnut

function Doughnut({ countries, hover, onHover, onPick }: { countries: CcCountry[]; hover: string | null; onHover: (c: string | null) => void; onPick: (c: string) => void }) {
  const size = 148;
  const r = 56;
  const C = 2 * Math.PI * r;
  const total = countries.reduce((n, c) => n + c.total, 0);
  const live = countries.filter((c) => c.total > 0);
  const gap = live.length > 1 ? 2.5 : 0;
  // Cumulative start offset of each slice along the ring.
  const starts = live.map((_, i) => live.slice(0, i).reduce((n, c) => n + (c.total / total) * C, 0));
  const focused = hover ? countries.find((c) => c.code === hover) : null;

  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} className="size-full -rotate-90" role="img" aria-label={live.map((c) => `${c.name} ${c.total}`).join(", ")}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#F1F5F9" strokeWidth={18} />
        {live.map((c, i) => {
          const dash = Math.max(0.01, (c.total / total) * C - gap);
          return (
            <circle key={c.code} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={c.color}
              strokeWidth={hover === c.code ? 24 : 18} strokeDasharray={`${dash} ${C - dash}`} strokeDashoffset={-starts[i]}
              opacity={hover && hover !== c.code ? 0.35 : 1}
              className="cursor-pointer transition-[stroke-width,opacity] duration-200"
              onMouseEnter={() => onHover(c.code)} onMouseLeave={() => onHover(null)} onClick={() => onPick(c.code)}>
              <title>{`${c.name}: ${c.total} students (${Math.round(c.share * 100)}%)`}</title>
            </circle>
          );
        })}
      </svg>
      <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
        <div className="max-w-[88px]">
          <p className="tabular-nums text-[24px] font-bold leading-none tracking-tight text-ink">{(focused ?? { total }).total.toLocaleString("en-IN")}</p>
          <p className="mt-1 truncate text-[10.5px] font-medium uppercase tracking-[0.06em] text-ink-3">
            {focused ? `${focused.name} · ${Math.round(focused.share * 100)}%` : "Students"}
          </p>
        </div>
      </div>
    </div>
  );
}

function CountriesLevel({ countries, onPick }: { countries: CcCountry[]; onPick: (code: string) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  return (
    <div className="flex min-h-0 flex-1 items-center gap-3 px-4 pb-3 max-sm:flex-col sm:gap-5">
      <Doughnut countries={countries} hover={hover} onHover={setHover} onPick={onPick} />
      <ul className="min-h-0 w-full min-w-0 flex-1 self-stretch py-1 max-sm:divide-y max-sm:divide-line-soft max-sm:border-t max-sm:border-line-soft sm:space-y-1 sm:overflow-y-auto">
        {countries.map((c) => (
          <li key={c.code}>
            <button type="button" onClick={() => onPick(c.code)} onMouseEnter={() => setHover(c.code)} onMouseLeave={() => setHover(null)}
              className={cn("group flex w-full min-w-0 items-center gap-3 rounded-xl px-3 py-2.5 text-left ring-1 ring-inset transition-colors duration-150 active:bg-slate-50 max-sm:rounded-none max-sm:px-0 sm:py-2",
                hover === c.code ? "bg-slate-50 ring-slate-200" : "ring-transparent hover:bg-slate-50")}>
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: c.color }} aria-hidden />
              <span className="h-3.5 w-5 shrink-0 overflow-hidden rounded-[3px] ring-1 ring-slate-900/10"><CountryFlag code={c.code} /></span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-[14px] font-semibold text-ink sm:text-[13px]">{c.name}</span>
                  <span className="tabular-nums shrink-0 text-[13px] font-bold text-ink">{c.total}<span className="ml-1.5 text-[11.5px] font-medium text-ink-3">{Math.round(c.share * 100)}%</span></span>
                </span>
                <span className="mt-0.5 block truncate text-[12px] tabular-nums text-ink-3 sm:text-[11.5px]">
                  Active {c.processing + c.pendingActivation} · Visa Approved {c.visaApproved} · On Hold {c.onHold}
                </span>
                <MixBar mix={c} className="mt-1.5 h-1" />
              </span>
              <ChevronRight className="size-4 shrink-0 text-ink-4 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-ink-2" />
            </button>
          </li>
        ))}
        {!countries.length ? <li className="px-3 py-4 text-[12.5px] text-ink-3">No countries configured yet.</li> : null}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- universities

function UniversitiesLevel({ universities, onPick }: { universities: CcUniversity[]; onPick: (id: string) => void }) {
  // Phones: name + total, then one plain-language line (no count grid). The columns start at sm.
  const cols = "grid items-center gap-x-1 sm:grid-cols-[minmax(0,1fr)_repeat(5,2.75rem)_4.5rem]";
  return (
    <div className="flex min-h-0 flex-1 flex-col px-4 pb-2">
      <div className={cn(cols, "shrink-0 border-b border-line-soft px-2 pb-1.5 max-sm:hidden text-[10.5px] font-semibold uppercase tracking-[0.05em] text-ink-4")}>
        <span>University</span>
        <span className="text-right">Total</span>
        <span className="text-right">Active</span>
        <span className="text-right">Done</span>
        <span className="text-right">Hold</span>
        <span className="text-right">Visa</span>
        <span className="text-right max-sm:hidden">Mix</span>
      </div>
      <ul className="min-h-0 flex-1 py-1 max-sm:divide-y max-sm:divide-line-soft max-sm:border-t max-sm:border-line-soft sm:overflow-y-auto">
        {universities.map((u) => (
          <li key={u.id}>
            <button type="button" onClick={() => onPick(u.id)} className="flex w-full min-w-0 items-center gap-3 py-3 text-left active:bg-slate-50 sm:hidden">
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-[14px] font-semibold text-ink">{u.shortName}</span>
                  <span className="shrink-0 text-[14px] font-bold tabular-nums text-ink">{u.total}</span>
                </span>
                <span className="mt-0.5 block truncate text-[12px] tabular-nums text-ink-3">
                  Active {u.processing + u.pendingActivation} · Done {u.completed} · Hold {u.onHold} · Visa {u.visaApproved}
                </span>
                {u.total ? <MixBar mix={u} className="mt-1.5 h-1" /> : null}
              </span>
              <ChevronRight className="size-4 shrink-0 text-ink-4" />
            </button>
            <button type="button" onClick={() => onPick(u.id)} title={u.name}
              className={cn(cols, "max-sm:hidden group w-full rounded-lg px-2 py-2 text-left sm:py-1.5 tabular-nums text-[12.5px] transition-colors duration-150 hover:bg-slate-50")}>
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate font-semibold text-ink group-hover:text-accent">{u.shortName}</span>
                <span className="hidden truncate text-[11px] text-ink-4 xl:inline">{u.name !== u.shortName ? u.name : ""}</span>
              </span>
              <span className="text-right font-bold text-ink">{u.total}</span>
              <span className="text-right text-ink-2">{u.processing + u.pendingActivation}</span>
              <span className="text-right text-ink-2">{u.completed}</span>
              <span className={cn("text-right", u.onHold ? "font-semibold text-amber-700" : "text-ink-4")}>{u.onHold}</span>
              <span className={cn("text-right", u.visaApproved ? "font-semibold text-indigo-700" : "text-ink-4")}>{u.visaApproved}</span>
              <span className="pl-2 max-sm:hidden">{u.total ? <MixBar mix={u} /> : <span className="block text-right text-[11px] text-ink-4">—</span>}</span>
            </button>
          </li>
        ))}
        {!universities.length ? <li className="px-2 py-4 text-[12.5px] text-ink-3">No universities for this country.</li> : null}
      </ul>
      <div className="flex shrink-0 flex-wrap gap-x-3 gap-y-1 border-t border-line-soft pt-1.5 text-[10.5px] text-ink-3 max-sm:hidden">
        {MIX_SEGMENTS.map((s) => <span key={s.key} className="inline-flex items-center gap-1"><span className={cn("size-1.5 rounded-full", s.bar)} />{s.label}</span>)}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- university detail

function Tile({ label, value, hint, tone }: { label: string; value: string | number; hint?: string; tone?: "amber" | "emerald" | "indigo" | "rose" }) {
  return (
    <div className="min-w-0 rounded-xl bg-slate-50/80 px-3 py-2.5 ring-1 ring-inset ring-slate-900/[0.04] sm:px-2.5 sm:py-2">
      <p className="truncate text-[10.5px] font-semibold uppercase tracking-[0.05em] text-ink-4 max-sm:text-[12px] max-sm:font-medium max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-3">{label}</p>
      <p className={cn("tabular-nums mt-0.5 text-[18px] font-bold leading-6 text-ink",
        tone === "amber" && "text-amber-700", tone === "emerald" && "text-emerald-700", tone === "indigo" && "text-indigo-700", tone === "rose" && "text-rose-700")}>{value}</p>
      {hint ? <p className="truncate text-[10.5px] text-ink-3">{hint}</p> : null}
    </div>
  );
}

function UniversityLevel({ university: u, stages }: { university: CcUniversity; stages: StageSlice[] }) {
  const max = Math.max(1, ...stages.map((s) => s.count));
  const rate = pct(u.visaApproved, u.total - u.withdrawn);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 px-4 pb-4 sm:gap-2.5 sm:pb-3">
      <div className="grid shrink-0 grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
        <Tile label="Enrolled" value={u.total} hint={u.withdrawn ? `${u.withdrawn} withdrawn` : undefined} />
        <Tile label="Processing" value={u.processing} hint={`${u.pendingActivation} pending activation`} />
        <Tile label="Completed" value={u.completed} tone={u.completed ? "emerald" : undefined} />
        <Tile label="On Hold" value={u.onHold} tone={u.onHold ? "amber" : undefined} />
        <Tile label="Visa Rate" value={`${rate}%`} hint={`${u.visaApproved} approved`} tone="indigo" />
        <Tile label="Pending Actions" value={u.pendingActions} tone={u.pendingActions ? "rose" : undefined} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        <p className="mb-1 shrink-0 text-[10.5px] font-semibold uppercase tracking-[0.05em] text-ink-4">Stage distribution · {u.shortName} workflow</p>
        <ul className="min-h-0 flex-1 space-y-2.5 sm:space-y-1 sm:overflow-y-auto">
          {stages.map((s) => (
            <li key={s.key} className="grid grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)_2rem] sm:grid-cols-[minmax(0,9.5rem)_minmax(0,1fr)_2rem] items-center gap-2 text-[12px]" title={`${s.label}: ${s.count}`}>
              <span className="flex min-w-0 items-center gap-1 truncate text-ink-2">
                <span className="truncate">{s.label}</span>
                {s.kind === "visa" ? <Pill tone="indigo" className="h-4 px-1 text-[9.5px]">VISA</Pill> : null}
              </span>
              <span className="h-2 overflow-hidden rounded-full bg-slate-100">
                <span className={cn("block h-full rounded-full transition-[width] duration-500",
                  s.key === "done" ? "bg-emerald-500" : s.key === "activation" ? "bg-slate-300" : s.kind === "visa" ? "bg-indigo-500" : "bg-blue-500")}
                  style={{ width: `${(s.count / max) * 100}%` }} />
              </span>
              <span className="tabular-nums text-right font-semibold text-ink">{s.count}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- panel

export function OperationalAnalytics({ countries, universities, stageMix, scope, onScope }: {
  countries: CcCountry[];
  universities: CcUniversity[];
  stageMix: Record<string, StageSlice[]>;
  scope: CcScopeState;
  onScope: (s: CcScopeState) => void;
}) {
  const country = scope.country ? countries.find((c) => c.code === scope.country) : undefined;
  const university = scope.university ? universities.find((u) => u.id === scope.university) : undefined;
  const level = university ? 3 : country ? 2 : 1;
  const crumbs = [
    { label: "All Countries", go: () => onScope({ country: null, university: null }) },
    ...(country ? [{ label: country.name, go: () => onScope({ country: country.code, university: null }) }] : []),
    ...(university ? [{ label: university.shortName, go: () => undefined }] : []),
  ];
  const back = crumbs.length > 1 ? crumbs[crumbs.length - 2] : null;

  return (
    <section className={cn(CC_CARD, "flex min-w-0 sm:min-h-[20rem] flex-col overflow-hidden lg:min-h-0 lg:flex-[55]")}>
      <header className="flex shrink-0 items-center gap-2 px-4 pt-4 pb-3 sm:pt-3 sm:pb-2">
        {back ? (
          <button type="button" onClick={back.go} aria-label={`Back to ${back.label}`}
            className="inline-flex h-9 max-w-[40%] shrink-0 items-center gap-1 rounded-lg px-2 text-[12px] sm:h-7 sm:max-w-none font-semibold text-ink-2 ring-1 ring-inset ring-line transition-colors hover:bg-slate-50 hover:text-ink">
            <ArrowLeft className="size-3.5 shrink-0" /> <span className="truncate">{back.label}</span>
          </button>
        ) : (
          <span className="hidden size-7 shrink-0 place-items-center rounded-lg bg-blue-50 text-blue-600 sm:grid"><Globe2 className="size-4" /></span>
        )}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold leading-5 text-ink sm:text-[14px] sm:font-bold"><span className="max-sm:hidden">Operational </span>Analytics</h2>
          <nav aria-label="Analytics scope" className="flex min-w-0 items-center gap-1 text-[12.5px] leading-[18px] text-ink-3 sm:text-[11.5px] sm:leading-4">
            {crumbs.map((c, i) => (
              <span key={c.label} className="flex min-w-0 items-center gap-1">
                {i ? <span className="text-ink-4">›</span> : null}
                {i < crumbs.length - 1 ? (
                  <button type="button" onClick={c.go} className="truncate hover:text-accent">{c.label}</button>
                ) : <span className="truncate font-semibold text-ink-2" aria-current="page">{c.label}</span>}
              </span>
            ))}
          </nav>
        </div>
        {university ? <span className="hidden max-w-[40%] truncate text-[11.5px] text-ink-3 xl:block" title={university.name}>{university.name}</span> : null}
      </header>

      <div key={`${level}:${scope.country}:${scope.university}`} className="flex min-h-0 flex-1 flex-col animate-fade-in">
        {level === 1 ? (
          <CountriesLevel countries={countries} onPick={(code) => onScope({ country: code, university: null })} />
        ) : level === 2 ? (
          <UniversitiesLevel universities={universities.filter((u) => u.countryCode === country!.code)} onPick={(id) => onScope({ country: country!.code, university: id })} />
        ) : (
          <UniversityLevel university={university!} stages={stageMix[university!.id] ?? []} />
        )}
      </div>
    </section>
  );
}
