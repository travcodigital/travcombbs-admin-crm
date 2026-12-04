"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Check, ChevronRight, FileWarning, Globe2, Hourglass, Plane, Radio, SearchX, ShieldCheck, Stamp, X } from "lucide-react";
import type { AppRole } from "@/types/database";
import type { CockpitData } from "@/lib/cockpit";
import { PHASES, phaseLabel, type VisaPhase, type VisaStudent } from "@/lib/visa-model";
import { cn, includesQuery } from "@/lib/utils";
import { Avatar } from "@/components/ui/avatar";
import { CountryFlag } from "@/components/ui/country-flag";
import { SearchInput } from "@/components/ui/search-input";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";
import { FilterPill, type FilterOption } from "@/components/students/filter-pill";
import { CountUp, MiniTrack, PHASE_STYLE, PhasePill, Ring } from "./visa-ui";
import { VisaDetail, VisaDetailSkeleton } from "./visa-detail";

const PAGE = 60;
const PRIORITY: Record<VisaPhase, number> = { awaiting: 0, preparing: 1, not_started: 2, pending_activation: 3, approved: 4 };
const ROW_GRID = "grid-cols-1 gap-y-2 md:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)_minmax(0,1.25fr)_minmax(0,1.5fr)_auto] md:gap-x-4";

const stageKey = (s: VisaStudent) => s.derived.currentStage?.shortName ?? (s.derived.approved ? "Visa complete" : "Not started");
const pendingDocs = (s: VisaStudent) => s.derived.pending.filter((p) => !p.payment);
const toggleSet = (set: Set<string>, value: string) => { const next = new Set(set); if (next.has(value)) next.delete(value); else next.add(value); return next; };

function FlagBadge({ code }: { code: string }) {
  return <span className="inline-block h-3.5 w-5 shrink-0 overflow-hidden rounded-[3px] shadow-[0_0_0_1px_rgba(15,23,42,0.1)] [&_svg]:size-full" aria-hidden><CountryFlag code={code} /></span>;
}

/* ------------------------------------------------------------------ overview */

function StatChip({ icon: Icon, label, value, tone }: { icon: typeof Plane; label: string; value: number; tone: string }) {
  return (
    <div className="flex items-center gap-2.5 rounded-xl bg-white/[0.06] px-3 py-2 ring-1 ring-white/10 backdrop-blur-sm">
      <span className={cn("grid size-7 shrink-0 place-items-center rounded-lg", tone)}><Icon className="size-3.5" /></span>
      <span className="min-w-0">
        <CountUp value={value} className="block text-[17px] font-bold leading-5 text-white" />
        <span className="block truncate text-[11px] font-medium text-white/55">{label}</span>
      </span>
    </div>
  );
}

function Overview({ scope, phases, onPhase }: { scope: VisaStudent[]; phases: Set<string>; onPhase: (phase: VisaPhase) => void }) {
  const counts = useMemo(() => {
    const c: Record<VisaPhase, number> = { pending_activation: 0, not_started: 0, preparing: 0, awaiting: 0, approved: 0 };
    for (const s of scope) c[s.derived.phase] += 1;
    return c;
  }, [scope]);
  const live = scope.filter((s) => s.derived.phase !== "approved" && s.derived.phase !== "pending_activation");
  const docsPending = live.reduce((n, s) => n + pendingDocs(s).length, 0);
  const withDocs = live.filter((s) => pendingDocs(s).length > 0).length;
  const expiring = scope.filter((s) => s.visa?.validity && (s.visa.validity.tone === "amber" || s.visa.validity.tone === "rose")).length;
  const handoff = scope.filter((s) => s.derived.approved && s.derived.nodes.some((n) => n.kind === "departure" && n.state !== "done")).length;
  const total = scope.length;
  const rate = total ? Math.round((100 * counts.approved) / total) : 0;
  const pipeline = counts.not_started + counts.preparing + counts.awaiting;

  const byCountry = useMemo(() => {
    const map = new Map<string, { code: string; name: string; counts: Record<VisaPhase, number>; total: number }>();
    for (const s of scope) {
      const entry = map.get(s.countryCode) ?? { code: s.countryCode, name: s.country, counts: { pending_activation: 0, not_started: 0, preparing: 0, awaiting: 0, approved: 0 }, total: 0 };
      entry.counts[s.derived.phase] += 1; entry.total += 1; map.set(s.countryCode, entry);
    }
    return [...map.values()].sort((a, b) => b.total - a.total);
  }, [scope]);

  return (
    <section aria-label="Visa operations overview" className="relative overflow-hidden rounded-2xl bg-[#131726] text-white shadow-[0_18px_40px_-18px_rgba(19,23,38,0.55)]">
      <div aria-hidden className="visa-grid pointer-events-none absolute inset-0" />
      <div aria-hidden className="visa-drift pointer-events-none absolute -right-16 -top-24 size-72 rounded-full bg-blue-600/30 blur-3xl" />
      <div aria-hidden className="visa-drift pointer-events-none absolute -bottom-28 left-1/4 size-64 rounded-full bg-emerald-500/15 blur-3xl [animation-delay:-4s]" />

      <div className="relative grid gap-x-8 gap-y-4 p-4 sm:p-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,19rem)]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="grid size-8 place-items-center rounded-xl bg-gradient-to-br from-blue-500 to-indigo-600 shadow-[0_6px_18px_-4px_rgba(79,70,229,0.7)]"><Stamp className="size-4" /></span>
            <div>
              <h1 className="text-[17px] font-bold leading-5 tracking-[-0.01em] text-white">Visa Operations</h1>
              <p className="text-[11.5px] text-white/50">Command centre · every student, every country</p>
            </div>
            <span className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-emerald-400/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 ring-1 ring-emerald-400/20">
              <span className="relative grid size-2 place-items-center"><span className="visa-ring absolute inset-0 rounded-full bg-emerald-400/60" /><span className="size-1.5 rounded-full bg-emerald-400" /></span>
              Live · synced with student records
            </span>
          </div>

          {/* Pipeline funnel: tiles are filters */}
          <div role="group" aria-label="Filter by visa status" className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
            {PHASES.map((p) => {
              const on = phases.has(p.key);
              const style = PHASE_STYLE[p.key];
              return (
                <button key={p.key} type="button" aria-pressed={on} onClick={() => onPhase(p.key)} title={p.hint}
                  className={cn("group relative overflow-hidden rounded-xl px-3 pb-2.5 pt-2 text-left ring-1 transition-all duration-200 hover:-translate-y-0.5",
                    on ? "bg-white/[0.14] ring-white/40" : "bg-white/[0.05] ring-white/10 hover:bg-white/[0.09]")}>
                  <span className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-[0.07em] text-white/55">
                    {p.short}
                    {on ? <Check className="size-3 text-white" strokeWidth={3} /> : <span className={cn("size-1.5 rounded-full", style.dot)} />}
                  </span>
                  <CountUp value={counts[p.key]} className="mt-0.5 block text-[24px] font-bold leading-7 tracking-[-0.02em]" />
                  <span className="tabular text-[11px] text-white/45">{total ? Math.round((100 * counts[p.key]) / total) : 0}% of students</span>
                  <span aria-hidden className={cn("absolute inset-x-0 bottom-0 h-[3px] origin-left transition-transform duration-300 group-hover:scale-y-150", style.bar)}
                    style={{ transform: `scaleX(${total ? Math.max(0.04, counts[p.key] / total) : 0})` }} />
                </button>
              );
            })}
          </div>

          {/* Proportional pipeline bar + country split */}
          <div className="mt-3 space-y-2">
            <div className="flex h-2 overflow-hidden rounded-full bg-white/10" role="img" aria-label="Students by visa status">
              {PHASES.map((p) => counts[p.key] ? <span key={p.key} className={cn("visa-grow-x h-full", PHASE_STYLE[p.key].bar)} style={{ width: `${(100 * counts[p.key]) / total}%` }} title={`${p.label}: ${counts[p.key]}`} /> : null)}
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-1.5">
              {byCountry.map((c) => (
                <div key={c.code} className="flex min-w-0 items-center gap-2 text-[12px]">
                  <FlagBadge code={c.code} />
                  <span className="font-medium text-white/85">{c.name}</span>
                  <span className="tabular text-white/50">{c.total}</span>
                  <span className="flex h-1.5 w-14 overflow-hidden rounded-full bg-white/10" aria-hidden>
                    {PHASES.map((p) => c.counts[p.key] ? <span key={p.key} className={cn("h-full", PHASE_STYLE[p.key].bar)} style={{ width: `${(100 * c.counts[p.key]) / c.total}%` }} /> : null)}
                  </span>
                  <span className="tabular text-emerald-300/90">{c.counts.approved} approved</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Gauge + secondary metrics */}
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3.5 lg:grid-cols-1 lg:content-between">
          <div className="flex items-center gap-3.5">
            <Ring value={rate} size={84} stroke={8} color="#34d399" track="rgba(255,255,255,0.12)" label="Visa approval rate">
              <span className="text-center"><span className="text-[20px] font-bold leading-none"><CountUp value={rate} /></span><span className="text-[11px] font-semibold text-white/55">%</span></span>
            </Ring>
            <div className="hidden min-w-0 lg:block">
              <p className="text-[13px] font-semibold text-white">Approved</p>
              <p className="text-[11.5px] leading-4 text-white/50"><span className="tabular text-white/80">{counts.approved}</span> of <span className="tabular text-white/80">{total}</span> students</p>
              <p className="mt-1 text-[11.5px] text-white/50"><span className="tabular text-sky-300">{pipeline}</span> in the pipeline</p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <StatChip icon={FileWarning} label={`Docs pending · ${withDocs} students`} value={docsPending} tone="bg-amber-400/15 text-amber-300" />
            <StatChip icon={Hourglass} label="Awaiting visa" value={counts.awaiting} tone="bg-sky-400/15 text-sky-300" />
            <StatChip icon={Plane} label="Ready for departure" value={handoff} tone="bg-emerald-400/15 text-emerald-300" />
            <StatChip icon={ShieldCheck} label="Visas expiring ≤30d" value={expiring} tone="bg-rose-400/15 text-rose-300" />
          </div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ list */

function Row({ s, index, active, onOpen }: { s: VisaStudent; index: number; active: boolean; onOpen: () => void }) {
  const d = s.derived;
  const docs = pendingDocs(s);
  const locked = d.phase === "pending_activation";
  return (
    <li className="visa-rise" style={{ animationDelay: `${Math.min(index, 14) * 22}ms` }}>
      <button type="button" onClick={onOpen} aria-label={`Open visa file for ${s.name}`}
        className={cn("group grid w-full items-center px-4 py-2.5 text-left transition-colors duration-150", ROW_GRID,
          active ? "bg-blue-50/70" : "hover:bg-slate-50/80")}>
        <span className="flex min-w-0 items-center gap-2.5">
          <Avatar name={s.name} size="sm" />
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-semibold text-ink">{s.name}</span>
            <span className="figure block truncate text-[11.5px] text-ink-3">{s.code}</span>
          </span>
        </span>

        <span className="min-w-0">
          <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-ink-2"><FlagBadge code={s.countryCode} /><span className="truncate">{s.university}</span></span>
          <span className="block truncate text-[11.5px] text-ink-3">{[s.course, s.intake].filter(Boolean).join(" · ") || s.country}</span>
        </span>

        <span className="min-w-0 space-y-1.5">
          <MiniTrack nodes={d.nodes} approved={d.approved} />
          <span className="block truncate text-[11.5px] text-ink-3">
            {locked ? "Awaiting activation" : d.currentStage ? <><span className="font-medium text-ink-2">{d.currentStage.shortName}</span>{d.currentStep ? <> · Step <span className="tabular">{d.currentStep.number}/{d.currentStep.of}</span> {d.currentStep.title}</> : null}</>
              : d.approved ? "Visa journey complete" : "—"}
          </span>
        </span>

        <span className="min-w-0 space-y-1">
          <span className="flex min-w-0 flex-wrap items-center gap-1">
            {locked ? <span className="text-[11.5px] text-ink-4">Documents locked</span>
              : docs.length === 0 ? <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-emerald-600"><Check className="size-3" strokeWidth={3} /> {d.approved ? "Nothing pending" : "All documents in"}</span>
              : <>
                {docs.slice(0, 2).map((p) => <span key={p.id} className="max-w-[9.5rem] truncate rounded-md bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 ring-1 ring-amber-200/70" title={`${p.stepTitle} · ${p.title}`}>{p.title}</span>)}
                {docs.length > 2 ? <span className="tabular rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-ink-3">+{docs.length - 2}</span> : null}
              </>}
          </span>
          <span className="flex min-w-0 items-center gap-1 text-[11.5px] font-medium text-blue-600"><ArrowRight className="size-3 shrink-0" /><span className="truncate">{d.nextAction}</span></span>
        </span>

        <span className="flex items-center justify-between gap-2 md:justify-end">
          <PhasePill phase={d.phase} label={PHASES.find((p) => p.key === d.phase)!.short} />
          <ChevronRight className="size-4 text-ink-4 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-ink-2" />
        </span>
      </button>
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

  // Overview reflects Country + University only, so the funnel always shows the whole picture for that scope.
  const scope = useMemo(() => students.filter((s) => (!country.size || country.has(s.countryCode)) && (!uni.size || uni.has(s.universityId))), [students, country, uni]);

  const rows = useMemo(() => {
    const list = scope.filter((s) =>
      (!phase.size || phase.has(s.derived.phase)) && (!stage.size || stage.has(stageKey(s))) &&
      (!docs.size || (docs.has("__any") ? pendingDocs(s).length > 0 : false) || pendingDocs(s).some((p) => docs.has(p.title))) &&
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
    const pendingCounts = countBy((s) => pendingDocs(s).map((p) => p.title));
    return {
      country: opt(countBy((s) => [s.countryCode]), (k) => countryName.get(k) ?? k),
      uni: universities.filter((u) => !country.size || country.has(u.countryCode)).map((u) => ({ value: u.id, label: u.short, count: students.filter((s) => s.universityId === u.id).length })),
      stage: opt(countBy((s) => [stageKey(s)])),
      phase: PHASES.map((p) => ({ value: p.key, label: p.label, count: students.filter((s) => s.derived.phase === p.key).length })),
      docs: [{ value: "__any", label: "Any pending document", count: students.filter((s) => pendingDocs(s).length > 0).length }, ...opt(pendingCounts)],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [students, countries, universities, country]);

  const filtered = Boolean(q.trim() || country.size || uni.size || stage.size || phase.size || docs.size);
  const reset = () => { setQ(""); setCountry(new Set()); setUni(new Set()); setStage(new Set()); setPhase(new Set()); setDocs(new Set()); setLimit(PAGE); };
  const shown = rows.slice(0, limit);
  const current = openId ? students.find((s) => s.id === openId) : null;

  return (
    <div className="space-y-3">
      <Overview scope={scope} phases={phase} onPhase={(p) => { setPhase((prev) => toggleSet(prev, p)); setLimit(PAGE); }} />

      <div className="flex flex-wrap items-center gap-2">
        <SearchInput value={q} onChange={(v) => { setQ(v); setLimit(PAGE); }} placeholder="Search name, TRV ID, university…" className="w-full sm:w-64" />
        <FilterPill label="Country" options={options.country} selected={country} onChange={(next) => { setCountry(next); setUni(new Set()); setLimit(PAGE); }} />
        <FilterPill label="University" options={options.uni} selected={uni} onChange={(n) => { setUni(n); setLimit(PAGE); }} />
        <FilterPill label="Visa stage" options={options.stage} selected={stage} onChange={(n) => { setStage(n); setLimit(PAGE); }} />
        <FilterPill label="Visa status" options={options.phase} selected={phase} onChange={(n) => { setPhase(n); setLimit(PAGE); }} />
        <FilterPill label="Pending docs" options={options.docs} selected={docs} onChange={(n) => { setDocs(n); setLimit(PAGE); }} />
        {filtered ? <button type="button" onClick={reset} className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[12.5px] font-medium text-blue-600 hover:bg-blue-50"><X className="size-3.5" /> Reset</button> : null}
        <p className="ml-auto text-[12.5px] text-ink-3" aria-live="polite">
          <span className="tabular font-semibold text-ink">{rows.length}</span> of <span className="tabular">{students.length}</span> students
        </p>
      </div>

      <section className="overflow-hidden rounded-2xl bg-white shadow-[0_4px_24px_rgba(15,23,42,0.05)] ring-1 ring-slate-900/[0.04]">
        <div className={cn("hidden border-b border-slate-100 bg-slate-50/70 px-4 py-2 text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-4 md:grid", ROW_GRID)}>
          <span>Student</span><span>University · Course</span><span>Journey · Current step</span><span>Pending · Next action</span><span className="w-24 text-right">Status</span>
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
      <p className="flex items-center gap-1.5 px-1 text-[11.5px] text-ink-4"><Radio className="size-3" /> Visa status is derived from each student&apos;s admission workflow, documents and visa record — nothing here is stored separately.</p>

      <SlideOverDrawer open={Boolean(openId)} onClose={() => open(null)} width="lg"
        title={current ? <span className="flex items-center gap-2">Visa file <PhasePill phase={current.derived.phase} label={phaseLabel(current.derived.phase)} /></span> : "Visa file"}
        description={current ? <span className="figure">{current.code}</span> : undefined}>
        {openId && detail && detail.student.id === openId ? <VisaDetail key={detail.student.id} data={detail} viewer={viewer} today={today} /> : openId ? <VisaDetailSkeleton /> : null}
      </SlideOverDrawer>
    </div>
  );
}
