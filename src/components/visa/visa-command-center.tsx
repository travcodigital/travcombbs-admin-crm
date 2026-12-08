"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, Globe2, SearchX, X } from "lucide-react";
import type { AppRole } from "@/types/database";
import type { CockpitData } from "@/lib/cockpit";
import { PHASES, phaseLabel, type VisaPhase, type VisaStudent } from "@/lib/visa-model";
import { cn, includesQuery } from "@/lib/utils";
import { Avatar } from "@/components/ui/avatar";
import { CountryFlag } from "@/components/ui/country-flag";
import { SearchInput } from "@/components/ui/search-input";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";
import { FilterPill, type FilterOption } from "@/components/students/filter-pill";
import { MiniTrack, PHASE_STYLE, PhasePill } from "./visa-ui";
import { VisaDetail, VisaDetailSkeleton } from "./visa-detail";
import { VisaDocsCell } from "./visa-docs-cell";
import { pendingVisaDocs } from "@/lib/visa-readiness";
import { useCrmRealtime } from "@/hooks/use-crm-realtime";
import { VISA_TABLES } from "@/lib/realtime-sync";

const PAGE = 60;
const PRIORITY: Record<VisaPhase, number> = { awaiting: 0, preparing: 1, not_started: 2, pending_activation: 3, approved: 4 };
// Below md each row is a card: name + status on top, then university, journey and visa docs full width.
const ROW_GRID = "grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.35fr)_5rem_8.5rem] md:gap-x-4";

const stageKey = (s: VisaStudent) => s.derived.currentStage?.shortName ?? (s.derived.approved ? "Visa complete" : "Not started");
// Pending docs = the SAME per-student checklist as the X/N counter (visa-readiness.ts), never another document list.
const pendingDocs = (s: VisaStudent) => pendingVisaDocs(s.readiness);
const toggleSet = (set: Set<string>, value: string) => { const next = new Set(set); if (next.has(value)) next.delete(value); else next.add(value); return next; };

function FlagBadge({ code }: { code: string }) {
  return <span className="inline-block h-3.5 w-5 shrink-0 overflow-hidden rounded-[3px] shadow-[0_0_0_1px_rgba(15,23,42,0.1)] [&_svg]:size-full" aria-hidden><CountryFlag code={code} /></span>;
}

/* ------------------------------------------------------------------ status chips (quick filter, counts for the Country · University scope) */

function PhaseChips({ scope, phases, onPhase }: { scope: VisaStudent[]; phases: Set<string>; onPhase: (phase: VisaPhase) => void }) {
  const counts = useMemo(() => {
    const c: Record<VisaPhase, number> = { pending_activation: 0, not_started: 0, preparing: 0, awaiting: 0, approved: 0 };
    for (const s of scope) c[s.derived.phase] += 1;
    return c;
  }, [scope]);
  return (
    <div role="group" aria-label="Filter by visa status" className="flex items-center gap-1 max-sm:-mx-3 max-sm:overflow-x-auto max-sm:overscroll-x-contain max-sm:px-3 max-sm:[scrollbar-width:none] sm:flex-wrap max-sm:[&::-webkit-scrollbar]:hidden">
      {PHASES.map((p) => {
        const on = phases.has(p.key);
        return (
          <button key={p.key} type="button" aria-pressed={on} onClick={() => onPhase(p.key)} title={p.hint}
            className={cn("inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[12px] font-medium transition-colors sm:h-7 duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40",
              on ? "bg-slate-900 text-white" : "text-ink-2 hover:bg-slate-100")}>
            <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", PHASE_STYLE[p.key].dot)} />
            {p.short}
            <span className={cn("tabular text-[11.5px]", on ? "text-white/70" : "text-ink-4")}>{counts[p.key]}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ list */

function Row({ s, index, active, onOpen }: { s: VisaStudent; index: number; active: boolean; onOpen: () => void }) {
  const d = s.derived;
  const locked = d.phase === "pending_activation";
  return (
    <li className="visa-rise" style={{ animationDelay: `${Math.min(index, 14) * 22}ms` }}>
      {/* Row click opens the visa file (mouse convenience); the name links to the Student Profile and the status
          button is the keyboard path to the visa file. */}
      <div onClick={onOpen}
        className={cn("group grid w-full cursor-pointer items-center px-3.5 py-3 text-left sm:px-4 md:py-2 transition-colors duration-150", ROW_GRID,
          active ? "bg-blue-50/70" : "hover:bg-slate-50/80")}>
        <span className="col-start-1 row-start-1 flex min-w-0 items-center gap-2.5 md:col-auto md:row-auto">
          <Avatar name={s.name} size="sm" />
          <span className="min-w-0">
            <Link href={`/students/${s.id}`} onClick={(e) => e.stopPropagation()} title={`Open ${s.name}'s Student Profile`}
              className="block w-fit max-w-full truncate rounded-sm text-[13px] font-semibold text-ink underline-offset-2 transition-colors hover:text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40">
              {s.name}
            </Link>
            <span className="figure block truncate text-[11.5px] text-ink-3">{s.code}</span>
          </span>
        </span>

        <span className="col-span-2 min-w-0 max-md:pl-[2.6rem] md:col-span-1">
          <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-ink-2"><FlagBadge code={s.countryCode} /><span className="truncate">{s.university}</span></span>
          <span className="block truncate text-[11.5px] text-ink-3">{[s.course, s.intake].filter(Boolean).join(" · ") || s.country}</span>
        </span>

        <span className="col-span-2 min-w-0 space-y-1 max-md:pl-[2.6rem] md:col-span-1">
          <MiniTrack nodes={d.nodes} approved={d.approved} />
          <span className="block truncate text-[11.5px] text-ink-3">
            {locked ? "Awaiting activation" : d.currentStage ? <><span className="font-medium text-ink-2">{d.currentStage.shortName}</span>{d.currentStep ? <> · Step <span className="tabular">{d.currentStep.number}/{d.currentStep.of}</span> {d.currentStep.title}</> : null}</>
              : d.approved ? "Visa journey complete" : "—"}
          </span>
        </span>

        <span className="col-span-2 flex items-center gap-1.5 max-md:pl-[2.6rem] md:col-span-1 md:block">
          <span className="text-[11.5px] text-ink-3 md:hidden">Visa docs</span>
          <VisaDocsCell readiness={s.readiness} />
        </span>

        <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(); }} aria-label={`Open visa file for ${s.name}`}
          className="col-start-2 row-start-1 -my-1 flex min-h-10 items-center justify-end gap-1 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 md:col-auto md:row-auto md:my-0 md:min-h-0 md:gap-2">
          <PhasePill phase={d.phase} label={PHASES.find((p) => p.key === d.phase)!.short} />
          <ChevronRight className="size-4 text-ink-4 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-ink-2" />
        </button>
      </div>
    </li>
  );
}

/* ------------------------------------------------------------------ page */

export function VisaCommandCenter({ students, countries, universities, today, selectedId, detail, viewer }: {
  students: VisaStudent[];
  countries: { code: string; name: string }[];
  universities: { id: string; short: string; countryCode: string }[];
  today: string;
  selectedId: string | null;
  detail: CockpitData | null;
  viewer: { id: string; role: AppRole };
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  // Real-time: any student's visa-document upload / replacement / removal re-reads readiness (X/N) and the journey.
  useCrmRealtime({ tables: VISA_TABLES });
  const [q, setQ] = useState("");
  const [country, setCountry] = useState(new Set<string>());
  const [uni, setUni] = useState(new Set<string>());
  const [stage, setStage] = useState(new Set<string>());
  const [phase, setPhase] = useState(new Set<string>());
  const [docs, setDocs] = useState(new Set<string>());
  const [limit, setLimit] = useState(PAGE);
  const [openId, setOpenId] = useState<string | null>(selectedId);

  const open = (id: string | null) => {
    setOpenId(id);
    startTransition(() => router.replace(id ? `/visa?student=${id}` : "/visa", { scroll: false }));
  };

  // Status chip counts reflect Country + University only, so they always show the whole picture for that scope.
  const scope = useMemo(() => students.filter((s) => (!country.size || country.has(s.countryCode)) && (!uni.size || uni.has(s.universityId))), [students, country, uni]);

  const rows = useMemo(() => {
    const list = scope.filter((s) =>
      (!phase.size || phase.has(s.derived.phase)) && (!stage.size || stage.has(stageKey(s))) &&
      (!docs.size || (docs.has("__any") ? pendingDocs(s).length > 0 : false) || pendingDocs(s).some((label) => docs.has(label))) &&
      includesQuery(q, s.name, s.code, s.university, s.country, s.course, s.intake, s.derived.nextAction));
    return list.sort((a, b) => PRIORITY[a.derived.phase] - PRIORITY[b.derived.phase] || pendingDocs(b).length - pendingDocs(a).length || a.name.localeCompare(b.name));
  }, [scope, phase, stage, docs, q]);

  const countBy = (keys: (s: VisaStudent) => string[]) => {
    const m = new Map<string, number>();
    for (const s of students) for (const k of new Set(keys(s))) m.set(k, (m.get(k) ?? 0) + 1);
    return m;
  };
  const options = useMemo(() => {
    const opt = (m: Map<string, number>, label: (k: string) => string = (k) => k): FilterOption[] => [...m].map(([value, count]) => ({ value, label: label(value), count })).sort((a, b) => a.label.localeCompare(b.label));
    const countryName = new Map(countries.map((c) => [c.code, c.name]));
    const pendingCounts = countBy((s) => pendingDocs(s));
    return {
      country: opt(countBy((s) => [s.countryCode]), (k) => countryName.get(k) ?? k),
      uni: universities.filter((u) => !country.size || country.has(u.countryCode)).map((u) => ({ value: u.id, label: u.short, count: students.filter((s) => s.universityId === u.id).length })),
      stage: opt(countBy((s) => [stageKey(s)])),
      docs: [{ value: "__any", label: "Any pending document", count: students.filter((s) => pendingDocs(s).length > 0).length }, ...opt(pendingCounts)],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [students, countries, universities, country]);

  const filtered = Boolean(q.trim() || country.size || uni.size || stage.size || phase.size || docs.size);
  const reset = () => { setQ(""); setCountry(new Set()); setUni(new Set()); setStage(new Set()); setPhase(new Set()); setDocs(new Set()); setLimit(PAGE); };
  const shown = rows.slice(0, limit);
  const current = openId ? students.find((s) => s.id === openId) : null;

  return (
    // The page title lives in the shell's command bar (crumbsFor('/visa')); the page itself opens on its toolbar.
    <div className="space-y-2">
      <div role="toolbar" aria-label="Search and filter visa students" className="flex flex-wrap items-center gap-1.5 sm:gap-2">
        <SearchInput value={q} onChange={(v) => { setQ(v); setLimit(PAGE); }} placeholder="Search name, TRV ID, university…" className="w-full sm:w-64" />
        <FilterPill label="Country" options={options.country} selected={country} onChange={(next) => { setCountry(next); setUni(new Set()); setLimit(PAGE); }} />
        <FilterPill label="University" options={options.uni} selected={uni} onChange={(n) => { setUni(n); setLimit(PAGE); }} />
        <FilterPill label="Visa stage" options={options.stage} selected={stage} onChange={(n) => { setStage(n); setLimit(PAGE); }} />
        <FilterPill label="Pending docs" options={options.docs} selected={docs} onChange={(n) => { setDocs(n); setLimit(PAGE); }} />
        {filtered ? <button type="button" onClick={reset} className="inline-flex h-10 items-center gap-1 rounded-lg px-2 sm:h-8 text-[12.5px] font-medium text-blue-600 hover:bg-blue-50"><X className="size-3.5" /> Reset</button> : null}
        <p className="ml-auto whitespace-nowrap text-[12.5px] text-ink-3 max-sm:w-full max-sm:text-right" aria-live="polite">
          <span className="tabular font-semibold text-ink">{rows.length}</span> of <span className="tabular">{students.length}</span> students
        </p>
      </div>

      <section aria-label="Visa Management" className="overflow-hidden rounded-xl bg-white shadow-card ring-1 ring-slate-900/[0.04]">
        <div className="border-b border-slate-100 px-3 py-1.5">
          <PhaseChips scope={scope} phases={phase} onPhase={(p) => { setPhase((prev) => toggleSet(prev, p)); setLimit(PAGE); }} />
        </div>
        <div className={cn("hidden border-b border-slate-100 bg-slate-50/70 px-4 py-1.5 text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-4 md:grid", ROW_GRID)}>
          <span>Student</span><span>University · Course</span><span>Journey · Current step</span><span title="Required visa documents uploaded, of the student's own workflow checklist">Visa docs</span><span className="text-right">Status</span>
        </div>
        {shown.length ? (
          <ul className="divide-y divide-slate-100">
            {shown.map((s, i) => <Row key={s.id} s={s} index={i} active={s.id === openId} onOpen={() => open(s.id)} />)}
          </ul>
        ) : (
          <div className="flex flex-col items-center px-6 py-14 text-center">
            <span className="mb-3 grid size-11 place-items-center rounded-2xl bg-blue-50 text-blue-600">{students.length ? <SearchX className="size-5" /> : <Globe2 className="size-5" />}</span>
            <p className="text-[14px] font-semibold text-ink">{students.length ? "No students match these filters" : "No students in the visa pipeline yet"}</p>
            <p className="mt-1 max-w-sm text-[12.5px] leading-5 text-ink-3">{students.length ? "Loosen a filter or clear the search to see more of the pipeline." : "Students appear here as soon as they are enrolled."}</p>
            {filtered ? <button type="button" onClick={reset} className="mt-3 text-[12.5px] font-medium text-blue-600 hover:text-blue-700">Reset filters</button> : null}
          </div>
        )}
        {rows.length > shown.length ? (
          <button type="button" onClick={() => setLimit((l) => l + PAGE)} className="flex w-full items-center justify-center gap-1.5 border-t border-slate-100 py-2.5 text-[12.5px] font-medium text-blue-600 hover:bg-blue-50/60">
            Show {Math.min(PAGE, rows.length - shown.length)} more <span className="tabular text-ink-4">({rows.length - shown.length} remaining)</span>
          </button>
        ) : null}
      </section>

      <SlideOverDrawer open={Boolean(openId)} onClose={() => open(null)} width="lg"
        title={current ? <span className="flex items-center gap-2">Visa file <PhasePill phase={current.derived.phase} label={phaseLabel(current.derived.phase)} /></span> : "Visa file"}
        description={current ? <span className="figure">{current.code}</span> : undefined}>
        {openId && detail && detail.student.id === openId ? <VisaDetail key={detail.student.id} data={detail} viewer={viewer} today={today} readiness={current?.readiness ?? null} /> : openId ? <VisaDetailSkeleton /> : null}
      </SlideOverDrawer>
    </div>
  );
}
