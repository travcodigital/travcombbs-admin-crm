"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { GeoOption } from "@/app/api/geo/route";
import { Field, Input } from "@/components/ui/form";
import { SearchSelect } from "@/components/ui/search-select";
import { NEET_OPTIONS } from "@/lib/schemas/student";
import type { NeetQualification } from "@/types/database";
import { ageOn, cn } from "@/lib/utils";

// ---------------------------------------------------------------- Bento form card (matches Overview)
const TILE = {
  blue: "bg-blue-100 text-blue-600",
  violet: "bg-violet-100 text-violet-600",
  emerald: "bg-emerald-100 text-emerald-600",
  amber: "bg-amber-100 text-amber-600",
  slate: "bg-slate-100 text-slate-600",
} as const;

export function FormCard({ icon, tone, title, description, aside, children }: {
  icon: ReactNode; tone: keyof typeof TILE; title: string; description?: string; aside?: ReactNode; children: ReactNode;
}) {
  return (
    <section className="rounded-2xl bg-white p-4 ring-1 ring-slate-900/[0.04] max-sm:shadow-card sm:p-5 sm:shadow-[0_4px_24px_rgba(15,23,42,0.05)]">
      <header className="mb-4 flex items-center gap-3">
        <span className={cn("hidden size-10 shrink-0 place-items-center sm:grid rounded-xl [&_svg]:size-5", TILE[tone])}>{icon}</span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] font-semibold text-ink">{title}</h3>
          {description ? <p className="text-[12.5px] text-ink-3">{description}</p> : null}
        </div>
        {aside}
      </header>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

// ---------------------------------------------------------------- NEET qualification (MD / DMD)
/** Compact segmented pill toggle (input height). The DMD note appears only when DMD is selected. */
export function NeetToggle({ value, onChange }: { value: NeetQualification; onChange: (value: NeetQualification) => void }) {
  return (
    <div className="space-y-1.5">
      <p className="text-[12.5px] font-medium text-ink">NEET qualification status<span className="ml-0.5 text-crimson">*</span></p>
      <div role="radiogroup" aria-label="NEET qualification status" className="flex min-h-10 w-full rounded-xl bg-slate-100 p-1 sm:inline-flex sm:h-10 sm:w-auto sm:max-w-full">
        {(["MD", "DMD"] as const).map((key) => {
          const active = value === key;
          return (
            <button key={key} type="button" role="radio" aria-checked={active} onClick={() => onChange(key)}
              className={cn("min-w-0 flex-1 rounded-lg px-2.5 py-1.5 text-[12.5px] leading-4 transition-[background-color,color,box-shadow] duration-150 sm:flex-none sm:whitespace-nowrap sm:px-3.5 sm:py-0 sm:text-[13px]",
                active ? cn("bg-white font-medium shadow-sm", key === "MD" ? "text-emerald-700" : "text-amber-700") : "text-ink-3 hover:text-ink")}>
              {NEET_OPTIONS[key].label} · {NEET_OPTIONS[key].caption}
            </button>
          );
        })}
      </div>
      {value === "DMD" ? <p className="text-xs text-amber-700/90">Includes Undertaking document in Stage 04 Visa Doc</p> : null}
    </div>
  );
}

export const neetBadge = (value: NeetQualification) =>
  value === "DMD" ? { label: "DMD · Not NEET Qualified", className: "bg-amber-50 text-amber-700" } : { label: "MD · NEET Qualified", className: "bg-emerald-50 text-emerald-700" };

// ---------------------------------------------------------------- Date of birth with Minor badge
export function MinorBadge({ dob, today, override }: { dob: string; today: string; override?: boolean }) {
  const age = /^\d{4}-\d{2}-\d{2}$/.test(dob) && dob <= today ? ageOn(dob, today) : null;
  if (age === null) return null;
  const minor = age < 18 || override;
  return (
    <span aria-live="polite" className={cn("tabular rounded-full px-2 py-0.5 text-[11px] font-semibold", minor ? "bg-amber-50 text-amber-700" : "bg-slate-100 text-ink-3")}>
      {age} yrs · {age < 18 ? "Minor" : override ? "Minor (override)" : "Adult"}
    </span>
  );
}

// ---------------------------------------------------------------- Parents' contact (027) + Alternative Number
/**
 * The former Guardian row is the student's Alternative Number (students.alternate_phone) — the only alternative
 * contact field. Legacy guardian_name / guardian_phone values are never written or cleared from here.
 */
export type ParentContactKey = "fatherName" | "fatherPhone" | "motherName" | "motherPhone" | "alternatePhone";
export type ParentContacts = Record<ParentContactKey, string>;
const PARENT_ROWS = [
  { relation: "Father", name: "fatherName", phone: "fatherPhone" },
  { relation: "Mother", name: "motherName", phone: "motherPhone" },
] as const;

/** One row per relation (tag · name · phone), then the Alternative Number. Errors sit under the offending input. */
export function ParentContactFields({ idPrefix, value, onChange, errors = {} }: {
  idPrefix: string;
  value: ParentContacts;
  onChange: (key: ParentContactKey, value: string) => void;
  errors?: Partial<Record<ParentContactKey, string>>;
}) {
  return (
    <div className="space-y-2.5">
      <div className="hidden grid-cols-[76px_minmax(0,1fr)_minmax(0,1fr)] gap-3 text-[11.5px] font-medium text-ink-3 sm:grid">
        <span /><span>Name</span><span>Phone</span>
      </div>
      {PARENT_ROWS.map((row) => (
        <div key={row.relation} className="grid grid-cols-1 items-start gap-2 sm:grid-cols-[76px_minmax(0,1fr)_minmax(0,1fr)] sm:gap-3">
          <span className="inline-flex items-center text-[12.5px] font-semibold text-ink-2 sm:h-9">{row.relation}</span>
          {([[row.name, "text", `${row.relation}'s name`], [row.phone, "tel", "+91 98765 43210"]] as const).map(([key, type, placeholder]) => (
            <div key={key} className="min-w-0 space-y-1">
              <Input id={`${idPrefix}-${key}`} type={type} inputMode={type === "tel" ? "tel" : undefined} autoCapitalize={type === "tel" ? undefined : "words"} value={value[key]}
                aria-label={`${row.relation} ${type === "tel" ? "phone" : "name"}`} placeholder={placeholder}
                aria-invalid={Boolean(errors[key]) || undefined} className={cn(type === "tel" && "figure")}
                onChange={(e) => onChange(key, e.target.value)} />
              {errors[key] ? <p className="text-[12px] text-rose-600">{errors[key]}</p> : null}
            </div>
          ))}
        </div>
      ))}
      <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-[76px_minmax(0,1fr)_minmax(0,1fr)] sm:gap-3">
        <label htmlFor={`${idPrefix}-alternatePhone`} className="inline-flex items-center text-[12.5px] font-semibold leading-4 text-ink-2 sm:h-9">Alternative Number</label>
        <div className="min-w-0 space-y-1 sm:col-span-2">
          <Input id={`${idPrefix}-alternatePhone`} type="tel" inputMode="tel" value={value.alternatePhone} placeholder="+91 98765 43210"
            aria-invalid={Boolean(errors.alternatePhone) || undefined} className="figure"
            onChange={(e) => onChange("alternatePhone", e.target.value)} />
          {errors.alternatePhone ? <p className="text-[12px] text-rose-600">{errors.alternatePhone}</p> : null}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Country → State → City
const geoCache = new Map<string, Promise<GeoOption[]>>();
function loadGeo(query: string) {
  let hit = geoCache.get(query);
  if (!hit) {
    hit = fetch(`/api/geo${query}`).then((r) => (r.ok ? r.json() : { options: [] })).then((j: { options: GeoOption[] }) => j.options);
    hit.catch(() => geoCache.delete(query));
    geoCache.set(query, hit);
  }
  return hit;
}
function useGeo(query: string | null) {
  const [state, setState] = useState<{ query: string | null; options: GeoOption[] }>({ query: null, options: [] });
  useEffect(() => {
    if (query === null) return;
    let live = true;
    loadGeo(query).then((options) => live && setState({ query, options })).catch(() => live && setState({ query, options: [] }));
    return () => { live = false; };
  }, [query]);
  const ready = query !== null && state.query === query;
  return { options: ready ? state.options : [], loading: query !== null && !ready };
}

export type Residence = { country: string; state: string; city: string };

/**
 * Dependent location selects. Values are stored as names (e.g. "India" / "Goa" / "Panaji"); a new
 * country clears state and city, a new state clears city. Values outside the dataset still display.
 */
export function LocationFields({ idPrefix, value, onChange, errors = {}, onStatesKnown }: {
  idPrefix: string;
  value: Residence;
  onChange: (next: Residence) => void;
  errors?: Partial<Record<keyof Residence, string>>;
  /** Reports whether the chosen country has states, so callers can require one. */
  onStatesKnown?: (hasStates: boolean) => void;
}) {
  const countries = useGeo("");
  const countryCode = countries.options.find((c) => c.name === value.country)?.code ?? null;
  const states = useGeo(countryCode ? `?country=${countryCode}` : null);
  const stateCode = states.options.find((s) => s.name === value.state)?.code ?? null;
  const cities = useGeo(countryCode && stateCode ? `?country=${countryCode}&state=${stateCode}` : null);
  const statesReady = countryCode !== null && !states.loading;
  const noStates = statesReady && states.options.length === 0;
  const noCities = Boolean(stateCode) && !cities.loading && cities.options.length === 0;

  useEffect(() => { if (statesReady) onStatesKnown?.(!noStates); }, [statesReady, noStates, onStatesKnown]);

  const opts = (rows: GeoOption[]) => rows.map((r) => ({ value: r.name, label: r.name }));
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <Field label="Country" htmlFor={`${idPrefix}-country`} required error={errors.country}>
        <SearchSelect id={`${idPrefix}-country`} value={value.country} options={opts(countries.options)} loading={countries.loading}
          placeholder="Select country" invalid={Boolean(errors.country)}
          onChange={(country) => country !== value.country && onChange({ country, state: "", city: "" })} />
      </Field>
      <Field label="State" htmlFor={`${idPrefix}-state`} required={!noStates} error={errors.state}>
        <SearchSelect id={`${idPrefix}-state`} value={value.state} options={opts(states.options)} loading={states.loading}
          disabled={!value.country || noStates} invalid={Boolean(errors.state)}
          placeholder={!value.country ? "Select a country first" : noStates ? "No states listed" : "Select state"}
          onChange={(state) => state !== value.state && onChange({ ...value, state, city: "" })} />
      </Field>
      <Field label="City" htmlFor={`${idPrefix}-city`} error={errors.city}>
        {noCities || noStates ? (
          <Input id={`${idPrefix}-city`} value={value.city} onChange={(e) => onChange({ ...value, city: e.target.value })} placeholder="Enter city" disabled={!value.country} />
        ) : (
          <SearchSelect id={`${idPrefix}-city`} value={value.city} options={opts(cities.options)} loading={cities.loading}
            disabled={!value.state} invalid={Boolean(errors.city)}
            placeholder={!value.state ? "Select a state first" : "Select city"}
            onChange={(city) => onChange({ ...value, city })} />
        )}
      </Field>
    </div>
  );
}
