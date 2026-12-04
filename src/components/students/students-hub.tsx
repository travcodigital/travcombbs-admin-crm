"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, CheckCircle2, Search, X, Clock, GraduationCap, Layers, Plus, ShieldCheck, Users } from "lucide-react";
import type { RosterStudent } from "@/lib/roster";
import type { CountryOption, OnboardingOptions, UniversityOption } from "@/lib/students";
import { isPending, isProcessing, isVisaApproved } from "@/lib/roster-metrics";
import { stageLabel } from "@/lib/dms";
import { cn, includesQuery } from "@/lib/utils";
import { AddStudentModal } from "./add-student-modal";

type Kpi = "all" | "pending" | "processing" | "visa";

const CARD = "rounded-2xl bg-white ring-1 ring-slate-900/[0.05] shadow-[0_4px_20px_rgba(15,23,42,0.04)]";
const SELECT = "h-9 rounded-xl border border-slate-200/80 bg-white px-3 text-[13px] text-slate-700 outline-none transition-shadow focus:ring-2 focus:ring-blue-500/20";

// KPI predicates are the same ones the roster summaries use, so a card number always equals its filtered rows.
const KPIS: { key: Kpi; label: string; test: (s: RosterStudent) => boolean; Icon: typeof Users; icon: string; tint: string }[] = [
  { key: "all", label: "Total Students", test: () => true, Icon: Users, icon: "bg-blue-100 text-blue-600", tint: "bg-blue-50/70" },
  { key: "pending", label: "Pending Activation", test: isPending, Icon: Clock, icon: "bg-amber-100 text-amber-600", tint: "bg-amber-50/70" },
  { key: "processing", label: "Student Processing", test: isProcessing, Icon: Layers, icon: "bg-indigo-100 text-indigo-600", tint: "bg-indigo-50/70" },
  { key: "visa", label: "Visa Approved", test: isVisaApproved, Icon: ShieldCheck, icon: "bg-emerald-100 text-emerald-600", tint: "bg-emerald-50/70" },
];

/** Two lines only: stage, then the exact current step (derived in loadRoster from the already-fetched stage items). */
function stageLines(s: RosterStudent): [string, string | null] {
  if (s.status === "on_hold" || s.status === "withdrawn") return [s.status === "on_hold" ? "On Hold" : "Withdrawn", null];
  if (s.allStagesComplete || s.status === "completed") return ["Completed", null];
  if (!s.activated) return ["Pending Activation", "Verify Admission Fee"];
  if (s.currentStage) return [`${stageLabel(s.currentStage.number)} · ${s.currentStage.shortName}`, s.currentStage.stepName ?? "Stage Complete"];
  return ["Not started", null];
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
  initial: { q: string; country: string; university: string; kpi: string };
}) {
  const router = useRouter();
  const [enrolling, setEnrolling] = useState(false);
  const activeCountries = countries.filter((c) => c.isActive);
  const activeUnis = universities.filter((u) => u.isActive);

  const initCountry = activeCountries.find((c) => c.code.toLowerCase() === initial.country.toLowerCase())?.id ?? "all";
  const initUni = activeUnis.find((u) => u.code.toLowerCase() === initial.university.toLowerCase() && (initCountry === "all" || u.countryId === initCountry))?.id ?? "all";
  const [country, setCountry] = useState(initCountry);
  const [uni, setUni] = useState(initUni);
  const [kpi, setKpi] = useState<Kpi>(KPIS.some((x) => x.key === initial.kpi) ? (initial.kpi as Kpi) : "all");
  const [q, setQ] = useState(initial.q);

  const uniById = useMemo(() => new Map(universities.map((u) => [u.id, u])), [universities]);
  const uniChoices = activeUnis.filter((u) => country === "all" || u.countryId === country);
  const kpiCounts = useMemo(() => Object.fromEntries(KPIS.map((k) => [k.key, students.filter(k.test).length])) as Record<Kpi, number>, [students]);

  const rows = useMemo(() => {
    const kpiTest = KPIS.find((k) => k.key === kpi)!.test;
    return students.filter((s) => {
      const u = uniById.get(s.universityId);
      return (
        (country === "all" || u?.countryId === country) &&
        (uni === "all" || s.universityId === uni) &&
        kpiTest(s) &&
        includesQuery(q, s.fullName, s.studentCode, s.passportNumber, s.phone, s.email, s.externalPartnerId)
      );
    });
  }, [students, uniById, country, uni, kpi, q]);

  const filtered = country !== "all" || uni !== "all" || kpi !== "all" || Boolean(q.trim());
  const reset = () => { setCountry("all"); setUni("all"); setKpi("all"); setQ(""); };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-lg font-semibold tracking-tight text-slate-900">Student Management</h1>
        <button type="button" onClick={() => setEnrolling(true)}
          className="inline-flex h-9 items-center gap-1.5 rounded-full bg-blue-600 px-4 text-[13px] font-semibold text-white shadow-[0_4px_14px_rgba(37,99,235,0.28)] transition-colors hover:bg-blue-700 [&_svg]:size-4">
          <Plus /> Enroll Student
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        {KPIS.map((k) => {
          const on = kpi === k.key;
          return (
            <button key={k.key} type="button" aria-pressed={on} onClick={() => setKpi(on || k.key === "all" ? "all" : k.key)}
              className={cn("flex min-w-0 items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-left shadow-[0_4px_24px_rgba(15,23,42,0.05)] transition-all duration-150 hover:-translate-y-px",
                on ? cn(k.tint, "ring-2 ring-blue-500/50") : "bg-white ring-1 ring-slate-900/[0.05]")}>
              <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg [&_svg]:size-4", k.icon)}><k.Icon /></span>
              <span className="min-w-0">
                <span className="tabular block text-[20px] font-bold leading-6 tracking-[-0.02em] text-ink">{kpiCounts[k.key].toLocaleString("en-IN")}</span>
                <span className="block truncate text-[12px] font-medium text-ink-3">{k.label}</span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <label className={cn("flex h-9 w-64 items-center gap-2 overflow-hidden rounded-xl border border-slate-200/80 bg-white px-3 transition-shadow focus-within:ring-2 focus-within:ring-blue-500/20")}>
            <Search className="size-4 shrink-0 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search..." aria-label="Search students by name, TRV ID, phone, passport"
              title="Name, TRV ID, phone, passport, email or partner ID"
              className="min-w-0 flex-1 bg-transparent text-[13px] text-slate-700 outline-none placeholder:text-slate-400" />
            {q ? <button type="button" onClick={() => setQ("")} aria-label="Clear search" className="grid size-5 shrink-0 place-items-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="size-3.5" /></button> : null}
          </label>
          <select value={country} onChange={(e) => { setCountry(e.target.value); setUni("all"); }} aria-label="Country" className={SELECT}>
            <option value="all">All Countries</option>
            {activeCountries.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select value={uni} onChange={(e) => setUni(e.target.value)} aria-label="University" className={cn(SELECT, "max-w-[16rem]")}>
            <option value="all">All Universities</option>
            {uniChoices.map((u) => <option key={u.id} value={u.id}>{u.shortName}</option>)}
          </select>
        </div>
        <p className="text-[12.5px] text-slate-500">
          Showing <span className="tabular font-medium text-slate-700">{rows.length}</span> {rows.length === 1 ? "student" : "students"}
          {filtered ? <button type="button" onClick={reset} className="ml-2 font-medium text-blue-600 hover:text-blue-700">Reset filters</button> : null}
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
          <div className="max-h-[calc(100dvh-12.5rem)] overflow-y-auto overflow-x-hidden">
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
                  const [stage, step] = stageLines(s);
                  const dash = <span className="text-slate-300">—</span>;
                  const na = s.nextAction;
                  const done = s.status === "completed" || s.allStagesComplete;
                  const nextLabel = na ? (na.newStage ? `${stageLabel(na.stageNumber)} · ${na.title}` : na.title) : "";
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
                        {stage === "Pending Activation"
                          ? <span className="inline-flex max-w-full items-center rounded-md bg-amber-50 px-2 py-0.5 text-[12px] font-medium text-amber-700 ring-1 ring-amber-200/70"><span className="truncate">{stage}</span></span>
                          : <p className="truncate text-[13px] font-medium text-slate-900" title={stage}>{stage}</p>}
                        {step ? <p className="truncate text-[12px] text-slate-500" title={step}>{step}</p> : null}
                      </td>
                      <td className="min-w-0 py-3.5 pl-2.5 pr-4">
                        {na ? (
                          <span className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-slate-200/70 bg-slate-100/80 px-2.5 py-1 text-[12px] font-medium text-slate-700" title={nextLabel}>
                            <ArrowRight className="size-3 shrink-0 text-slate-400" /><span className="truncate">{nextLabel}</span>
                          </span>
                        ) : done ? (
                          <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200/70 bg-emerald-50 px-2.5 py-1 text-[12px] font-medium text-emerald-700"><CheckCircle2 className="size-3.5" />Completed</span>
                        ) : s.currentStage && s.activated && s.status !== "on_hold" && s.status !== "withdrawn" ? (
                          <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200/70 bg-emerald-50 px-2.5 py-1 text-[12px] font-medium text-emerald-700"><CheckCircle2 className="size-3.5" />Final Step</span>
                        ) : dash}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <AddStudentModal open={enrolling} onClose={() => setEnrolling(false)} options={options} today={today} />
    </div>
  );
}
