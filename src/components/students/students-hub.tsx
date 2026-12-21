"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, CheckCircle2, ChevronRight, Search, X, Clock, GraduationCap, Layers, Plus, ShieldCheck, Users } from "lucide-react";
import type { RosterStudent } from "@/lib/roster";
import type { CountryOption, OnboardingOptions, UniversityOption } from "@/lib/students";
import { isPending, isProcessing, isVisaApproved } from "@/lib/roster-metrics";
import { stageLabel } from "@/lib/dms";
import { cn, includesQuery } from "@/lib/utils";
import { SearchInput } from "@/components/ui/search-input";
import { DesktopOnly, MobileOnly } from "@/components/ui/table";
import { FilterButton, FilterChips, FilterSheet, SheetChoices, SheetField } from "@/components/ui/filter-sheet";
import { AddStudentModal } from "./add-student-modal";

type Kpi = "all" | "pending" | "processing" | "visa";

const CARD = "rounded-2xl bg-white ring-1 ring-slate-900/[0.05] shadow-[0_4px_20px_rgba(15,23,42,0.04)]";
const SELECT = "h-9 rounded-xl border border-slate-200/80 bg-white px-3 text-[13px] text-slate-700 outline-none transition-shadow focus:ring-2 focus:ring-blue-500/20";

// KPI predicates are the same ones the roster summaries use, so a card number always equals its filtered rows.
const KPIS: { key: Kpi; label: string; /** Phone strip */ short: string; test: (s: RosterStudent) => boolean; Icon: typeof Users; icon: string; tint: string }[] = [
  { key: "all", label: "Total Students", short: "Total", test: () => true, Icon: Users, icon: "bg-blue-100 text-blue-600", tint: "bg-blue-50/70" },
  { key: "pending", label: "Pending Activation", short: "Pending", test: isPending, Icon: Clock, icon: "bg-amber-100 text-amber-600", tint: "bg-amber-50/70" },
  { key: "processing", label: "Student Processing", short: "Processing", test: isProcessing, Icon: Layers, icon: "bg-indigo-100 text-indigo-600", tint: "bg-indigo-50/70" },
  { key: "visa", label: "Visa Approved", short: "Visa", test: isVisaApproved, Icon: ShieldCheck, icon: "bg-emerald-100 text-emerald-600", tint: "bg-emerald-50/70" },
];

type StageView = {
  /** Stable filter key (the Stage dropdown value). */
  key: string;
  label: string;
  sub: string | null;
  pill: "amber" | "rose" | null;
  /** Dropdown order: Pending Activation, No Passport, workflow stages by number, then the rest. */
  order: number;
  title?: string;
};

/**
 * The STAGE column (two lines: stage, then the exact current step) and the Stage filter share this one view.
 * Display priority: On Hold / Withdrawn → Completed → Pending Activation (Admission Fee not verified) →
 * No Passport (activated + passport No Passport / Renewal Required; display only, the workflow is untouched)
 * → the actual workflow stage and step. Updating the passport to Applied / Active shows the stage again.
 */
function stageView(s: RosterStudent): StageView {
  if (s.status === "on_hold") return { key: "on_hold", label: "On Hold", sub: null, pill: null, order: 900 };
  if (s.status === "withdrawn") return { key: "withdrawn", label: "Withdrawn", sub: null, pill: null, order: 910 };
  if (s.allStagesComplete || s.status === "completed") return { key: "completed", label: "Completed", sub: null, pill: null, order: 800 };
  if (!s.activated) return { key: "pending_activation", label: "Pending Activation", sub: "Verify Admission Fee", pill: "amber", order: 0 };
  const workflow = s.currentStage ? `${stageLabel(s.currentStage.number)} · ${s.currentStage.shortName}` : "Not started";
  if (s.passportBlocked) {
    return { key: "no_passport", label: "No Passport", sub: s.passportStatus === "renewal_required" ? "Renewal Required" : "Passport not available", pill: "rose", order: 1,
      title: `Passport ${s.passportStatus === "renewal_required" ? "renewal required" : "not available"} · workflow kept at ${workflow}${s.currentStage?.stepName ? ` · ${s.currentStage.stepName}` : ""}` };
  }
  if (s.currentStage) return { key: `stage:${s.currentStage.number}:${s.currentStage.shortName}`, label: workflow, sub: s.currentStage.stepName ?? "Stage Complete", pill: null, order: 10 + s.currentStage.number };
  return { key: "not_started", label: "Not started", sub: null, pill: null, order: 700 };
}

const PILL = {
  amber: "bg-amber-50 text-amber-700 ring-amber-200/70",
  rose: "bg-rose-50 text-rose-700 ring-rose-200/70",
} as const;

/** NEXT STEP cell content — shared by the desktop table and the mobile cards. */
function NextStep({ s }: { s: RosterStudent }) {
  const na = s.nextAction;
  const done = s.status === "completed" || s.allStagesComplete;
  const nextLabel = na ? (na.newStage ? `${stageLabel(na.stageNumber)} · ${na.title}` : na.title) : "";
  if (na) {
    return (
      <span className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-slate-200/70 bg-slate-100/80 px-2.5 py-1 text-[12px] font-medium text-slate-700" title={nextLabel}>
        <ArrowRight className="size-3 shrink-0 text-slate-400" /><span className="truncate">{nextLabel}</span>
      </span>
    );
  }
  if (done) return <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200/70 bg-emerald-50 px-2.5 py-1 text-[12px] font-medium text-emerald-700"><CheckCircle2 className="size-3.5" />Completed</span>;
  if (s.currentStage && s.activated && s.status !== "on_hold" && s.status !== "withdrawn") {
    return <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200/70 bg-emerald-50 px-2.5 py-1 text-[12px] font-medium text-emerald-700"><CheckCircle2 className="size-3.5" />Final Step</span>;
  }
  return <span className="text-slate-300">—</span>;
}

/** Phone chip for the student's place in the workflow — same view as the desktop STAGE column. */
const CHIP = {
  amber: "bg-amber-50 text-amber-800",
  rose: "bg-rose-50 text-rose-700",
  blue: "bg-blue-50 text-blue-700",
  emerald: "bg-emerald-50 text-emerald-700",
  slate: "bg-slate-100 text-slate-600",
} as const;
const DOT = { amber: "bg-amber-500", rose: "bg-rose-500", blue: "bg-blue-500", emerald: "bg-emerald-500", slate: "bg-slate-400" } as const;
const chipTone = (v: StageView): keyof typeof CHIP =>
  v.pill ?? (v.key === "completed" ? "emerald" : v.key.startsWith("stage:") ? "blue" : "slate");

/**
 * Below md: one tappable row per student (same rows, order and filters as the table). Name + stage chip, one muted
 * identity line, then the single thing to do next; contact and passport details are one tap away on the profile.
 */
function StudentCard({ s, university: u, view }: { s: RosterStudent; university: UniversityOption | undefined; view: StageView }) {
  const tone = chipTone(view);
  const next = s.nextAction?.title ?? (view.pill ? view.sub : null);
  return (
    <li>
      <Link href={`/students/${s.id}`} className="flex min-w-0 items-center gap-3 px-4 py-3.5 transition-colors active:bg-slate-50">
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center justify-between gap-2.5">
            <span className="truncate text-[15px] font-semibold tracking-[-0.01em] text-slate-900">{s.fullName}</span>
            <span title={view.title ?? view.label} className={cn("inline-flex h-6 max-w-[50%] shrink-0 items-center gap-1.5 rounded-md px-2 text-[11.5px] font-semibold", CHIP[tone])}>
              <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", DOT[tone])} /><span className="truncate">{view.label}</span>
            </span>
          </span>
          <span className="mt-1 block truncate text-[12.5px] tabular-nums text-slate-500" title={u?.name}>
            {[s.studentCode, u?.shortName, s.intakeShort].filter(Boolean).join(" · ")}
          </span>
          {next ? (
            <span className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[13px] text-slate-700">
              <span className="shrink-0 text-slate-400">Next</span><span className="truncate font-medium">{next}</span>
            </span>
          ) : null}
        </span>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-slate-300" />
      </Link>
    </li>
  );
}

export function StudentsHub({
  countries,
  universities,
  students,
  options,
  today,
  initial,
}: {
  countries: CountryOption[];
  universities: UniversityOption[];
  students: RosterStudent[];
  options: OnboardingOptions;
  today: string;
  initial: { q: string; country: string; university: string; kpi: string; stage?: string };
}) {
  const router = useRouter();
  const [enrolling, setEnrolling] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeCountries = countries.filter((c) => c.isActive);
  const activeUnis = universities.filter((u) => u.isActive);

  const initCountry = activeCountries.find((c) => c.code.toLowerCase() === initial.country.toLowerCase())?.id ?? "all";
  const initUni = activeUnis.find((u) => u.code.toLowerCase() === initial.university.toLowerCase() && (initCountry === "all" || u.countryId === initCountry))?.id ?? "all";
  const [country, setCountry] = useState(initCountry);
  const [uni, setUni] = useState(initUni);
  const [kpi, setKpi] = useState<Kpi>(KPIS.some((x) => x.key === initial.kpi) ? (initial.kpi as Kpi) : "all");
  const [q, setQ] = useState(initial.q);
  const [stage, setStage] = useState(initial.stage || "all");

  const uniById = useMemo(() => new Map(universities.map((u) => [u.id, u])), [universities]);
  const uniChoices = activeUnis.filter((u) => country === "all" || u.countryId === country);
  const kpiCounts = useMemo(() => Object.fromEntries(KPIS.map((k) => [k.key, students.filter(k.test).length])) as Record<Kpi, number>, [students]);
  const views = useMemo(() => new Map(students.map((s) => [s.id, stageView(s)])), [students]);

  const inPlace = useMemo(() => students.filter((s) => {
    const u = uniById.get(s.universityId);
    return (country === "all" || u?.countryId === country) && (uni === "all" || s.universityId === uni);
  }), [students, uniById, country, uni]);

  // Stage options: the effective stages present for the chosen country / university (with counts). The selected
  // stage stays listed even when another filter leaves it empty, so no filter is ever silently reset.
  const stageOptions = useMemo(() => {
    const byKey = new Map<string, { view: StageView; count: number }>();
    for (const s of inPlace) {
      const v = views.get(s.id)!;
      const hit = byKey.get(v.key);
      if (hit) hit.count++; else byKey.set(v.key, { view: v, count: 1 });
    }
    if (stage !== "all" && !byKey.has(stage)) {
      const v = students.map((s) => views.get(s.id)!).find((x) => x.key === stage);
      if (v) byKey.set(stage, { view: v, count: 0 });
    }
    return [...byKey.values()].sort((a, b) => a.view.order - b.view.order || a.view.label.localeCompare(b.view.label));
  }, [inPlace, views, students, stage]);

  const rows = useMemo(() => {
    const kpiTest = KPIS.find((k) => k.key === kpi)!.test;
    return inPlace.filter((s) => (
      (stage === "all" || views.get(s.id)?.key === stage) &&
      kpiTest(s) &&
      includesQuery(q, s.fullName, s.studentCode, s.passportNumber, s.phone, s.email, s.externalPartnerId)
    ));
  }, [inPlace, views, stage, kpi, q]);

  const filtered = country !== "all" || uni !== "all" || stage !== "all" || kpi !== "all" || Boolean(q.trim());
  const reset = () => { setCountry("all"); setUni("all"); setStage("all"); setKpi("all"); setQ(""); };

  // Phones: country / university / stage live in one sheet; each applied one is a removable chip.
  const chips = [
    country !== "all" && { key: "country", label: activeCountries.find((c) => c.id === country)?.name ?? "Country", onRemove: () => { setCountry("all"); setUni("all"); } },
    uni !== "all" && { key: "uni", label: uniById.get(uni)?.shortName ?? "University", onRemove: () => setUni("all") },
    stage !== "all" && { key: "stage", label: stageOptions.find((o) => o.view.key === stage)?.view.label ?? "Stage", onRemove: () => setStage("all") },
  ].filter((c) => c !== false);
  const countLabel = `${rows.length} ${rows.length === 1 ? "student" : "students"}`;

  return (
    <div className="space-y-3 sm:space-y-2.5">
      {/* Phones: search · Filters · Enroll in one row (the page title is the top bar's). */}
      <div className="flex items-center gap-2 sm:hidden">
        <SearchInput value={q} onChange={setQ} placeholder="Search students" className="h-10 flex-1" />
        <FilterButton iconOnly count={chips.length} onClick={() => setFiltersOpen(true)} />
        <button type="button" onClick={() => setEnrolling(true)} aria-label="Enroll Student"
          className="inline-flex h-10 shrink-0 items-center gap-1 rounded-lg bg-accent pl-2.5 pr-3.5 text-[13.5px] font-semibold text-white active:bg-accent-hover [&_svg]:size-4">
          <Plus /> Enroll
        </button>
      </div>
      <FilterChips items={chips} className="sm:hidden" />

      <div className="hidden items-center justify-between gap-3 sm:flex">
        <h1 className="min-w-0 truncate text-lg font-semibold tracking-tight text-slate-900">Student Management</h1>
        <button type="button" onClick={() => setEnrolling(true)}
          className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-blue-600 px-4 lg:h-9 text-[13px] font-semibold text-white shadow-[0_4px_14px_rgba(37,99,235,0.28)] transition-colors hover:bg-blue-700 [&_svg]:size-4">
          <Plus /> <span>Enroll </span>Student
        </button>
      </div>

      <div className="grid grid-cols-4 max-sm:divide-x max-sm:divide-line-soft max-sm:overflow-hidden max-sm:rounded-xl max-sm:border max-sm:border-line max-sm:bg-white max-sm:shadow-card sm:grid-cols-2 sm:gap-2.5 lg:grid-cols-4">
        {KPIS.map((k) => {
          const on = kpi === k.key;
          return (
            <button key={k.key} type="button" aria-pressed={on} onClick={() => setKpi(on || k.key === "all" ? "all" : k.key)}
              className={cn("flex min-w-0 items-center gap-2.5 px-2.5 py-2.5 text-left transition-all min-[390px]:px-3 duration-150 max-sm:active:bg-slate-50 sm:rounded-xl sm:px-3.5 sm:shadow-[0_4px_24px_rgba(15,23,42,0.05)] sm:hover:-translate-y-px",
                on ? cn("max-sm:shadow-[inset_0_-2px_0_var(--color-accent)]", k.tint, "sm:ring-2 sm:ring-blue-500/50") : "bg-white sm:ring-1 sm:ring-slate-900/[0.05]")}>
              <span className={cn("hidden size-8 shrink-0 place-items-center rounded-lg sm:grid [&_svg]:size-4", k.icon)}><k.Icon /></span>
              <span className="min-w-0">
                <span className="tabular block text-[20px] font-bold leading-6 tracking-[-0.02em] text-ink">{kpiCounts[k.key].toLocaleString("en-IN")}</span>
                <span className="block truncate text-[12px] font-medium text-ink-3 max-sm:text-[11.5px] max-sm:tracking-tight"><span className="sm:hidden">{k.short}</span><span className="max-sm:hidden">{k.label}</span></span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2.5 lg:flex-nowrap">
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2 max-sm:hidden sm:w-auto lg:flex-nowrap">
          <label className={cn("flex h-9 w-52 shrink-0 items-center gap-2 overflow-hidden rounded-xl border border-slate-200/80 bg-white px-3 transition-shadow focus-within:ring-2 focus-within:ring-blue-500/20")}>
            <Search className="size-4 shrink-0 text-slate-400" />
            <input type="search" enterKeyHint="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search..." aria-label="Search students by name, TRV ID, phone, passport"
              title="Name, TRV ID, phone, passport, email or partner ID"
              className="min-w-0 flex-1 bg-transparent text-[13px] text-slate-700 outline-none placeholder:text-slate-400 [&::-webkit-search-cancel-button]:hidden" />
            {q ? <button type="button" onClick={() => setQ("")} aria-label="Clear search" className="grid size-5 shrink-0 place-items-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="size-3.5" /></button> : null}
          </label>
          <select value={country} onChange={(e) => { setCountry(e.target.value); setUni("all"); }} aria-label="Country" className={cn(SELECT, "min-w-0 max-w-[9.5rem]")}>
            <option value="all">All Countries</option>
            {activeCountries.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select value={uni} onChange={(e) => setUni(e.target.value)} aria-label="University" className={cn(SELECT, "min-w-0 max-w-[11rem]")}>
            <option value="all">All Universities</option>
            {uniChoices.map((u) => <option key={u.id} value={u.id}>{u.shortName}</option>)}
          </select>
          <select value={stage} onChange={(e) => setStage(e.target.value)} aria-label="Stage" title="Filter by the stage shown in the Stage column"
            className={cn(SELECT, "min-w-0 max-w-[12.5rem]", stage !== "all" && "border-blue-300 bg-blue-50/40 text-blue-800")}>
            <option value="all">All Stages</option>
            {stageOptions.map(({ view, count }) => <option key={view.key} value={view.key}>{view.label} ({count})</option>)}
          </select>
        </div>
        <p className="shrink-0 whitespace-nowrap text-[12.5px] text-slate-500 max-sm:flex max-sm:w-full max-sm:items-center">
          <span className="max-sm:hidden">Showing </span><span className="tabular font-medium text-slate-700">{rows.length}</span><span className="whitespace-pre"> {rows.length === 1 ? "student" : "students"}</span>
          {filtered ? <button type="button" onClick={reset} className="ml-2 font-medium text-blue-600 hover:text-blue-700 max-sm:ml-auto max-sm:py-1">Reset filters</button> : null}
        </p>
      </div>

      {/* Layer 4 · table */}
      <section className={cn(CARD, "min-w-0 overflow-hidden")}>
        {rows.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-12 text-center">
            <span className="mb-3 grid size-11 place-items-center rounded-2xl bg-blue-50 text-blue-600 [&_svg]:size-5"><GraduationCap /></span>
            <p className="text-[14px] font-semibold text-slate-900">{students.length ? "No students match" : "No students yet"}</p>
            <p className="mt-1 max-w-xs text-[12.5px] leading-5 text-slate-500">{students.length ? "Try different filters or search." : "Use Enroll Student to add the first one."}</p>
            {filtered ? <button type="button" onClick={reset} className="mt-3 text-[12.5px] font-medium text-blue-600 hover:text-blue-700">Reset filters</button> : null}
          </div>
        ) : (
          <>
          <MobileOnly>
            <ul className="divide-y divide-slate-100">
              {rows.map((s) => <StudentCard key={s.id} s={s} university={uniById.get(s.universityId)} view={views.get(s.id)!} />)}
            </ul>
          </MobileOnly>
          <DesktopOnly className="max-h-[calc(100dvh-12.5rem)] overflow-y-auto overflow-x-hidden">
            <table className="w-full table-fixed text-left">
              <colgroup><col className="w-[15%]" /><col className="w-[10%]" /><col className="w-[9%]" /><col className="w-[11%]" /><col className="w-[8%]" /><col className="w-[8%]" /><col className="w-[17%]" /><col className="w-[22%]" /></colgroup>
              <thead className="sticky top-0 z-10 bg-slate-50/80 backdrop-blur-sm">
                <tr className="border-b border-slate-200/70 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="whitespace-nowrap py-3 pl-4 pr-2.5">Student</th><th className="whitespace-nowrap px-2.5 py-3">Contact</th><th className="whitespace-nowrap px-2.5 py-3">Passport</th>
                  <th className="whitespace-nowrap px-2.5 py-3">University</th><th className="whitespace-nowrap px-2.5 py-3">Course</th><th className="whitespace-nowrap px-2.5 py-3">Intake</th>
                  <th className="whitespace-nowrap px-2.5 py-3">Stage</th><th className="whitespace-nowrap py-3 pl-2.5 pr-4">Next Step</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((s) => {
                  const u = uniById.get(s.universityId);
                  const view = views.get(s.id)!;
                  const dash = <span className="text-slate-300">—</span>;
                  const cell = "min-w-0 px-2.5 py-3.5";
                  const plain = "truncate text-[13px] font-normal tabular-nums text-slate-700";
                  return (
                    <tr key={s.id} onClick={() => router.push(`/students/${s.id}`)} className="cursor-pointer transition-colors hover:bg-slate-50/70">
                      <td className="min-w-0 py-3.5 pl-4 pr-2.5">
                        <p className="truncate text-[13.5px] font-semibold text-slate-900" title={s.fullName}>{s.fullName}</p>
                        <p className="truncate text-[12px] font-normal tabular-nums text-slate-400" title={s.studentCode}>{s.studentCode}</p>
                      </td>
                      <td className={cell}><p className={plain} title={s.phone ?? undefined}>{s.phone ?? dash}</p></td>
                      <td className={cell}><p className={plain} title={s.passportNumber ?? undefined}>{s.passportNumber ?? dash}</p></td>
                      <td className={cell}>
                        {u ? <><p className="truncate text-[13px] font-medium text-slate-900" title={u.name}>{u.shortName}</p><p className="truncate text-[12px] text-slate-500" title={u.country}>{u.country}</p></> : dash}
                      </td>
                      <td className={cell}><p className={plain} title={s.course ?? undefined}>{s.course ?? dash}</p></td>
                      <td className={cell}><p className={plain} title={s.intake ?? undefined}>{s.intakeShort ?? dash}</p></td>
                      <td className={cell}>
                        {view.pill
                          ? <span title={view.title ?? view.label} className={cn("inline-flex max-w-full items-center rounded-md px-2 py-0.5 text-[12px] font-medium ring-1", PILL[view.pill])}><span className="truncate">{view.label}</span></span>
                          : <p className="truncate text-[13px] font-medium text-slate-900" title={view.label}>{view.label}</p>}
                        {view.sub ? <p className="truncate text-[12px] text-slate-500" title={view.title ?? view.sub}>{view.sub}</p> : null}
                      </td>
                      <td className="min-w-0 py-3.5 pl-2.5 pr-4">
                        <NextStep s={s} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DesktopOnly>
          </>
        )}
      </section>

      <FilterSheet open={filtersOpen} onClose={() => setFiltersOpen(false)} count={chips.length}
        onClear={() => { setCountry("all"); setUni("all"); setStage("all"); }} results={`Show ${countLabel}`}>
        <SheetField label="Country">
          <SheetChoices options={activeCountries.map((c) => ({ value: c.id, label: c.name }))} selected={new Set([country])}
            onToggle={(v) => { setCountry(v === country ? "all" : v); setUni("all"); }} />
        </SheetField>
        <SheetField label="University">
          <SheetChoices options={uniChoices.map((u) => ({ value: u.id, label: u.shortName }))} selected={new Set([uni])} onToggle={(v) => setUni(v === uni ? "all" : v)} />
        </SheetField>
        <SheetField label="Stage">
          <SheetChoices options={stageOptions.map(({ view, count }) => ({ value: view.key, label: view.label, count }))} selected={new Set([stage])} onToggle={(v) => setStage(v === stage ? "all" : v)} />
        </SheetField>
      </FilterSheet>

      <AddStudentModal open={enrolling} onClose={() => setEnrolling(false)} options={options} today={today} />
    </div>
  );
}
