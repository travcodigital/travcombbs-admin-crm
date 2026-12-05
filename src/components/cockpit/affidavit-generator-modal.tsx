"use client";

import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { ArrowLeft, Check, CircleAlert, Download, FilePen, Info, LoaderCircle, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { generateStudentAffidavit, prepareAffidavitData } from "@/app/actions/affidavits";
import type { PreparedAffidavit } from "@/lib/affidavits/generator";
import {
  AFFIDAVIT_RULE_LABELS, AFFIDAVIT_TEMPLATES, NAME_DIVERSION_DEPONENT_KEYS, NAME_DIVERSION_DOCUMENTS, NAME_DIVERSION_ROLES,
  getAffidavitTemplate, nameDiversionRoleFrom, validateAffidavitValues,
  type AffidavitFieldGroup, type AffidavitHistoryEntry, type AffidavitTemplate, type NameDiversionPresets, type ResolvedAffidavitField,
} from "@/lib/affidavits/registry";
import { Button, buttonClasses } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { IndianDateInput } from "@/components/ui/indian-date-input";
import { Modal } from "@/components/ui/modal";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useCockpit } from "./context";

/** How the modal was opened (each open is a fresh instance: the caller keys it). */
export type AffidavitModalIntent =
  | { kind: "pick" }
  | { kind: "template"; slug: string }
  | { kind: "regenerate"; slug: string; values: Record<string, string> }
  | { kind: "preview"; entry: AffidavitHistoryEntry };

type Step = 1 | 2 | 3;

export function templateLabel(slug: string, fallback: string) {
  return getAffidavitTemplate(slug)?.label ?? fallback;
}

/** Subtle checklist-rule pill (informational; never blocks generating). */
export function RulePill({ rule }: { rule: AffidavitTemplate["dmsRule"] }) {
  const r = AFFIDAVIT_RULE_LABELS[rule];
  if (!r) return null;
  return (
    <span title={`${r.hint} Informational only — you can generate it for any student.`}
      className="rounded-full bg-slate-100 px-1.5 py-px text-[10.5px] font-semibold uppercase tracking-[0.04em] text-ink-3">{r.label}</span>
  );
}

export function AffidavitGeneratorModal({ intent, onClose }: { intent: AffidavitModalIntent; onClose: () => void }) {
  const { data } = useCockpit();
  const studentId = data.student.id;
  const [step, setStep] = useState<Step>(intent.kind === "pick" ? 1 : intent.kind === "preview" ? 3 : 2);
  const [slug, setSlug] = useState<string | null>(intent.kind === "pick" ? null : intent.kind === "preview" ? intent.entry.template_slug : intent.slug);
  const [cameFromPick, setCameFromPick] = useState(intent.kind === "pick");
  const [seed, setSeed] = useState<Record<string, string> | null>(intent.kind === "regenerate" ? intent.values : null);
  const [result, setResult] = useState<AffidavitHistoryEntry | null>(intent.kind === "preview" ? intent.entry : null);
  const [loadKey, setLoadKey] = useState(0);
  const template = slug ? getAffidavitTemplate(slug) : null;

  const openTemplate = (next: string) => { setSlug(next); setSeed(null); setStep(2); setLoadKey((k) => k + 1); };
  const editNewVersion = () => {
    if (!result) return;
    setSeed(result.input_snapshot ?? null);
    setStep(2);
    setLoadKey((k) => k + 1);
  };

  const title = step === 1 ? "Generate Affidavit" : template ? template.label : "Affidavit";
  const description = step === 1 ? "Step 1 of 3 · Choose a template"
    : step === 2 ? "Step 2 of 3 · Review profile data and complete the missing details"
      : result ? `Step 3 of 3 · Preview · v${result.version}` : "Preview";

  return (
    <Modal open onClose={onClose} size="xl" title={title} description={description} bodyClassName="p-0">
      {step === 1 ? <PickStep onSelect={(s) => { setCameFromPick(true); openTemplate(s); }} onCancel={onClose} /> : null}
      {step === 2 && template ? (
        <ReviewStep key={`${template.slug}-${loadKey}`} studentId={studentId} template={template} seed={seed}
          onBack={() => setStep(1)} backLabel={cameFromPick || intent.kind === "template" ? "Change template" : "All templates"}
          onCancel={onClose}
          onGenerated={(entry) => { setResult(entry); setStep(3); }} />
      ) : null}
      {step === 3 && result ? <PreviewStep entry={result} onEdit={editNewVersion} onDone={onClose} /> : null}
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ Shared layout
/** Scrollable body + sticky footer inside the modal (the Modal body has no padding so the footer can stick). */
function StepFrame({ children, footer }: { children: ReactNode; footer: ReactNode }) {
  return (
    <div className="flex min-h-[min(34rem,calc(100dvh-9rem))] flex-col">
      <div className="flex-1 px-5 py-4">{children}</div>
      <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-line-soft bg-surface px-5 py-3">{footer}</div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ Step 1
function PickStep({ onSelect, onCancel }: { onSelect: (slug: string) => void; onCancel: () => void }) {
  return (
    <StepFrame footer={<><span className="flex-1" /><Button variant="secondary" size="sm" onClick={onCancel}>Cancel</Button></>}>
      <ul className="grid gap-2 sm:grid-cols-2">
        {AFFIDAVIT_TEMPLATES.map((t) => (
          <li key={t.slug} className="flex items-start gap-3 rounded-xl px-3.5 py-3 ring-1 ring-slate-200/80 transition-colors hover:bg-slate-50/70">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="text-[13.5px] font-semibold text-ink">{t.label}</h3>
                <RulePill rule={t.dmsRule} />
              </div>
              <p className="mt-0.5 line-clamp-2 text-[12px] leading-[17px] text-ink-3">{t.description}</p>
            </div>
            <Button size="xs" variant="secondary" onClick={() => onSelect(t.slug)}>Select</Button>
          </li>
        ))}
      </ul>
    </StepFrame>
  );
}

// ------------------------------------------------------------------------------------------------ Step 2
const GROUPS: { title: string; groups: AffidavitFieldGroup[] }[] = [
  { title: "Student", groups: ["student"] },
  { title: "Parent / Sponsor / Deponent", groups: ["sponsor", "parent"] },
  { title: "Authorised Representative", groups: ["representative"] },
  { title: "Document Details", groups: ["document"] },
];

function ReviewStep({ studentId, template, seed, onBack, backLabel, onCancel, onGenerated }: {
  studentId: string; template: AffidavitTemplate; seed: Record<string, string> | null;
  onBack: () => void; backLabel: string; onCancel: () => void; onGenerated: (entry: AffidavitHistoryEntry) => void;
}) {
  const { data } = useCockpit();
  const [prepared, setPrepared] = useState<PreparedAffidavit | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  /** Fields shown in "Required Details to Complete" — fixed at load so a field never jumps while typing. */
  const [focusKeys, setFocusKeys] = useState<string[]>([]);
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [attempted, setAttempted] = useState(false);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();

  useEffect(() => {
    let live = true;
    prepareAffidavitData(studentId, template.slug).then((res) => {
      if (!live) return;
      if (!res.ok) { setLoadError(res.error.message); return; }
      let initial: Record<string, string> = Object.fromEntries(res.data.fields.map((f) => [f.key, seed && typeof seed[f.key] === "string" ? seed[f.key] : f.value]));
      const nd = res.data.nameDiversion;
      if (nd) {
        // The person (from the regenerated version, else Student); document names are always the CURRENT saved ones.
        const role = nameDiversionRoleFrom(initial.subject_role) ?? "student";
        initial = seed ? { ...initial, subject_role: nd.roles[role].subject_role, ...Object.fromEntries(NAME_DIVERSION_DOCUMENTS.map((d) => [d.field, nd.roles[role][d.field] ?? ""])) }
          : { ...initial, ...nd.roles[role] };
      }
      const check = validateAffidavitValues(template, initial);
      setPrepared(res.data);
      setValues(initial);
      setFocusKeys(res.data.fields.filter((f) => f.required && !ND_OWN_KEYS.has(f.key) && (check.missingRequiredFields.includes(f.key) || check.errors[f.key])).map((f) => f.key));
    }).catch(() => live && setLoadError("The affidavit data could not be loaded. Please retry."));
    return () => { live = false; };
  }, [studentId, template, seed]);

  const check = useMemo(() => validateAffidavitValues(template, values), [template, values]);
  const valid = !!prepared && check.missingRequiredFields.length === 0 && Object.keys(check.errors).length === 0;
  const fieldError = (f: ResolvedAffidavitField): string | undefined => {
    if (serverErrors[f.key]) return serverErrors[f.key];
    if (!touched.has(f.key) && !attempted) return undefined;
    if (check.missingRequiredFields.includes(f.key)) return "Required.";
    return check.errors[f.key];
  };

  /** Switching the parent (Father → Mother / Guardian) swaps in that person's CRM name, unless staff typed a custom one. */
  const parentNames = useMemo(() => ({ Father: data.student.father_name ?? "", Mother: data.student.mother_name ?? "",
    Guardian: data.student.guardian_name ?? "" }) as Record<string, string>, [data.student]);
  const nd = prepared?.nameDiversion ?? null;
  const setValue = (key: string, value: string) => {
    setServerErrors((e) => { if (!e[key]) return e; const { [key]: _drop, ...rest } = e; void _drop; return rest; });
    setValues((prev) => {
      if (nd) return nameDiversionNext(nd, prev, key, value);
      const next = { ...prev, [key]: value };
      const field = prepared?.fields.find((f) => f.key === key);
      if (field && key.endsWith("_relation") && (field.group === "parent" || field.group === "sponsor")) {
        const nameKey = key.replace(/_relation$/, "_name");
        const known = Object.values(parentNames).filter(Boolean);
        if (nameKey in prev && (!prev[nameKey] || known.includes(prev[nameKey]))) {
          next[nameKey] = parentNames[value] ?? "";
          if (prev.signature_name && prev.signature_name === prev[nameKey]) next.signature_name = next[nameKey];
        }
      }
      return next;
    });
  };
  const touch = (key: string) => setTouched((t) => (t.has(key) ? t : new Set(t).add(key)));

  const generate = () => {
    setAttempted(true);
    if (!valid || !prepared) return;
    start(async () => {
      const res = await generateStudentAffidavit({ studentId, templateSlug: template.slug, values });
      if (!res.ok) {
        setServerErrors(Object.fromEntries(Object.entries(res.error.fieldErrors ?? {}).map(([k, v]) => [k, v[0] ?? "Invalid."])));
        toast.error(res.error.message);
        return;
      }
      const d = res.data;
      toast.success(`${template.label} v${d.version} generated${d.pdf_status === "ready" ? "" : " (DOCX)"}`);
      onGenerated({
        id: d.id, template_slug: d.template_slug, affidavit_name: d.affidavit_name, version: d.version, pdf_status: d.pdf_status,
        pdf_error: d.pdf_error, docx_file_size: d.docx_file_size, pdf_file_size: d.pdf_file_size, generated_by: d.generated_by,
        created_at: d.created_at, input_snapshot: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.replace(/\s+/g, " ").trim()])),
        endpoints: d.endpoints,
      });
    });
  };

  const footer = (
    <>
      <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft /> {backLabel}</Button>
      <span className="flex-1" />
      {prepared && !valid ? (
        <span className="hidden text-[12px] text-ink-3 sm:inline">
          {check.missingRequiredFields.length ? `${check.missingRequiredFields.length} required ${check.missingRequiredFields.length === 1 ? "field" : "fields"} left` : "Fix the highlighted fields"}
        </span>
      ) : null}
      <Button variant="secondary" size="sm" onClick={onCancel}>Cancel</Button>
      <Button size="sm" onClick={generate} disabled={!valid || pending}>
        {pending ? <LoaderCircle className="animate-spin" /> : <Sparkles />} {pending ? "Generating…" : "Generate & Preview"}
      </Button>
    </>
  );

  if (loadError) {
    return (
      <StepFrame footer={footer}>
        <p className="flex items-center gap-2 rounded-lg bg-rose-50 px-3 py-2.5 text-[13px] text-rose-700"><CircleAlert className="size-4 shrink-0" /> {loadError}</p>
      </StepFrame>
    );
  }
  if (!prepared) {
    return (
      <StepFrame footer={footer}>
        <div aria-busy className="grid gap-3 sm:grid-cols-2">
          {Array.from({ length: 8 }, (_, i) => <div key={i} className="space-y-1.5"><div className="h-3 w-28 animate-pulse rounded bg-slate-100" /><div className="h-9 animate-pulse rounded-lg bg-slate-100" /></div>)}
        </div>
      </StepFrame>
    );
  }

  const focus = prepared.fields.filter((f) => focusKeys.includes(f.key));
  const rest = prepared.fields.filter((f) => !focusKeys.includes(f.key) && !(nd && ND_OWN_KEYS.has(f.key)));
  const renderField = (f: ResolvedAffidavitField) => (
    <AffidavitFieldInput key={f.key} field={f} value={values[f.key] ?? ""} error={fieldError(f)}
      onChange={(v) => setValue(f.key, v)} onBlur={() => touch(f.key)} />
  );

  return (
    <StepFrame footer={footer}>
      <div className="space-y-5">
        <p className="text-[12.5px] leading-5 text-ink-3">{template.description}</p>
        {nd ? (
          <NameDiscrepancyFor presets={nd} values={values} error={serverErrors.subject_role ?? check.errors.subject_role}
            onRole={(label) => setValue("subject_role", label)} />
        ) : null}
        {focus.length ? (
          <section aria-labelledby="aff-required" className="rounded-xl bg-amber-50/50 p-4 ring-1 ring-amber-200/70">
            <h3 id="aff-required" className="flex items-center gap-1.5 text-[13px] font-semibold text-amber-900">
              <FilePen className="size-4" /> Required Details to Complete
              <span className="tabular ml-1 rounded-full bg-amber-100 px-1.5 text-[11px] font-semibold text-amber-800">{focus.length}</span>
            </h3>
            <p className="mb-3 mt-0.5 text-[12px] text-amber-800/80">Not stored in the student’s profile — enter them exactly as on the official records.</p>
            <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">{focus.map(renderField)}</div>
          </section>
        ) : (
          <p className="flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-[12.5px] text-emerald-800"><Check className="size-4" /> Every required detail is filled — review and generate.</p>
        )}
        {GROUPS.map((g) => {
          const fields = rest.filter((f) => g.groups.includes(f.group));
          if (!fields.length) return null;
          return (
            <section key={g.title} aria-label={g.title}>
              <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-4">{g.title}</h3>
              <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">{fields.map(renderField)}</div>
            </section>
          );
        })}
        <p className="flex items-center gap-1.5 text-[12px] text-ink-4"><Info className="size-3.5" /> Edits here apply only to this affidavit and won’t overwrite the student’s CRM profile.</p>
      </div>
    </StepFrame>
  );
}

// ------------------------------------------------------------------------------------------------ Name Diversion (043)
/** Shown by NameDiscrepancyFor, not as ordinary inputs: the person and their saved document names. */
const ND_OWN_KEYS = new Set<string>(["subject_role", ...NAME_DIVERSION_DOCUMENTS.map((d) => d.field)]);

/**
 * Next form values for Name Diversion. Choosing another person applies that person's suggestions to every
 * person-dependent field (subject, saved names, deponent, signature); switching the deponent relation swaps in that
 * deponent's details only where staff have not typed their own. Nothing here writes the saved details.
 */
function nameDiversionNext(nd: NameDiversionPresets, prev: Record<string, string>, key: string, value: string): Record<string, string> {
  if (key === "subject_role") {
    const role = nameDiversionRoleFrom(value);
    return role ? { ...prev, ...nd.roles[role] } : prev;
  }
  const next = { ...prev, [key]: value };
  if (key === "deponent_relation") {
    const before = nd.relations[prev.deponent_relation] ?? {};
    const after = nd.relations[value] ?? {};
    for (const k of NAME_DIVERSION_DEPONENT_KEYS) {
      if (!prev[k] || prev[k] === before[k]) next[k] = after[k] ?? "";
    }
    if (!prev.signature_name || prev.signature_name === prev.deponent_name) next.signature_name = next.deponent_name;
  } else if (key === "deponent_name" && prev.signature_name === prev.deponent_name) {
    next.signature_name = value;
  }
  return next;
}

/** "Name Discrepancy For" + the person's saved names (read-only here: they are edited in Name Diversion Details). */
function NameDiscrepancyFor({ presets, values, error, onRole }: {
  presets: NameDiversionPresets; values: Record<string, string>; error?: string; onRole: (label: string) => void;
}) {
  const role = nameDiversionRoleFrom(values.subject_role) ?? "student";
  const label = NAME_DIVERSION_ROLES.find((r) => r.key === role)!.label;
  const names = presets.profiles[role];
  return (
    <section aria-label="Name discrepancy" className="rounded-xl ring-1 ring-slate-200/80">
      <div className="flex flex-wrap items-end gap-3 px-3.5 pt-3">
        <Field label="Name Discrepancy For" htmlFor="aff-subject_role" required className="w-48">
          <Select id="aff-subject_role" value={values.subject_role ?? label} onChange={(e) => onRole(e.target.value)} aria-invalid={error ? true : undefined}>
            {NAME_DIVERSION_ROLES.map((r) => <option key={r.key} value={r.label}>{r.label}</option>)}
          </Select>
        </Field>
        <p className="min-w-0 flex-1 pb-2 text-[12px] leading-[17px] text-ink-3">
          {role === "student"
            ? "The student’s names. Deponent: the student when 18 or older, otherwise the father — change below if needed."
            : `The ${role}’s own names. The ${role} is the deponent and signs the affidavit.`}
        </p>
      </div>
      <dl className="mx-3.5 my-3 grid overflow-hidden rounded-lg bg-slate-50/80 ring-1 ring-slate-200/70 sm:grid-cols-4">
        {NAME_DIVERSION_DOCUMENTS.map((d, i) => {
          const name = names[d.key];
          return (
            <div key={d.key} className={cn("min-w-0 px-3 py-2", i > 0 && "border-t border-slate-200/70 sm:border-l sm:border-t-0")}>
              <dt className="text-[10.5px] font-semibold uppercase tracking-[0.05em] text-ink-4">{d.document}</dt>
              <dd className={cn("truncate text-[13px]", name ? "font-semibold text-ink" : "italic text-ink-4")} title={name ?? undefined}>{name ?? "Not saved"}</dd>
            </div>
          );
        })}
      </dl>
      {error ? (
        <p className="mx-3.5 mb-3 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-[12.5px] leading-[18px] text-amber-800">
          <CircleAlert className="mt-px size-4 shrink-0" />
          <span>{error} Close this window and update <strong className="font-semibold">Name Diversion Details → {label}</strong> in Settings.</span>
        </p>
      ) : null}
    </section>
  );
}

function AffidavitFieldInput({ field, value, error, onChange, onBlur }: {
  field: ResolvedAffidavitField; value: string; error?: string; onChange: (value: string) => void; onBlur: () => void;
}) {
  const id = `aff-${field.key}`;
  const fromProfile = field.source === "crm" && value === field.value;
  const edited = field.source === "crm" && value !== field.value;
  const aside = fromProfile ? <span className="text-[11px] font-medium text-emerald-700">From profile</span>
    : edited ? <span className="text-[11px] font-medium text-amber-700">Edited</span> : null;
  let hint: ReactNode = field.help;
  if (field.format === "aadhaar") {
    const digits = value.replace(/[\s-]/g, "");
    hint = digits ? (
      <span className={cn("tabular", /^\d{12}$/.test(digits) ? "text-emerald-700" : "text-ink-3")}>
        {/^\d{12}$/.test(digits) ? `${digits.slice(0, 4)} ${digits.slice(4, 8)} ${digits.slice(8)} ✓` : `${digits.replace(/\D/g, "").length}/12 digits`}
      </span>
    ) : "12-digit Aadhaar number.";
  }
  const common = { id, "aria-invalid": error ? true : undefined, "aria-describedby": error ? `${id}-error` : undefined, onBlur } as const;
  return (
    <Field label={field.label} htmlFor={id} required={field.required} error={error} hint={hint} aside={aside}
      className={field.type === "textarea" ? "sm:col-span-2" : undefined}>
      {field.type === "select" ? (
        <Select {...common} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Select…</option>
          {field.options?.map((o) => <option key={o} value={o}>{o}</option>)}
        </Select>
      ) : field.type === "date" ? (
        <div onBlur={onBlur}>
          <IndianDateInput id={id} value={value} onChange={onChange} invalid={!!error} aria-label={field.label} />
        </div>
      ) : field.type === "textarea" ? (
        <Textarea {...common} value={value} rows={2} maxLength={field.maxLength} className="min-h-16" onChange={(e) => onChange(e.target.value)} />
      ) : (
        <Input {...common} value={value} maxLength={field.maxLength} inputMode={field.format === "aadhaar" ? "numeric" : undefined}
          className={field.format === "aadhaar" ? "figure" : undefined} onChange={(e) => onChange(e.target.value)} />
      )}
    </Field>
  );
}

// ------------------------------------------------------------------------------------------------ Step 3
export function PdfDownloadButton({ entry, size = "sm" }: { entry: AffidavitHistoryEntry; size?: "xs" | "sm" }) {
  if (entry.endpoints.pdf) {
    return <a href={entry.endpoints.pdf.download} className={buttonClasses("secondary", size)}><Download /> PDF</a>;
  }
  const why = entry.pdf_status === "failed" ? "PDF conversion failed for this version — download the DOCX." : "PDF export is not configured on the server yet — download the DOCX.";
  return (
    <Tooltip content={why} className="max-w-72 whitespace-normal text-center">
      <span tabIndex={0} aria-label={`PDF unavailable: ${why}`}><Button variant="secondary" size={size} disabled><Download /> PDF</Button></span>
    </Tooltip>
  );
}

function PreviewStep({ entry, onEdit, onDone }: { entry: AffidavitHistoryEntry; onEdit: () => void; onDone: () => void }) {
  return (
    <StepFrame footer={
      <>
        <a href={entry.endpoints.docx.download} className={buttonClasses("secondary", "sm")}><Download /> Download DOCX</a>
        <PdfDownloadButton entry={entry} />
        <span className="flex-1" />
        <Button variant="secondary" size="sm" onClick={onEdit} disabled={!entry.input_snapshot}><FilePen /> Edit & Generate New Version</Button>
        <Button size="sm" onClick={onDone}><Check /> Done</Button>
      </>
    }>
      <AffidavitPreview entry={entry} />
    </StepFrame>
  );
}

/** PDF when the server produced one; otherwise the exact DOCX rendered in the browser (docx-preview, loaded on demand). */
export function AffidavitPreview({ entry }: { entry: AffidavitHistoryEntry }) {
  if (entry.endpoints.pdf) {
    return (
      <iframe title={`${entry.affidavit_name} v${entry.version} (PDF)`} src={entry.endpoints.pdf.preview}
        className="h-[min(70dvh,52rem)] w-full rounded-lg bg-slate-100 ring-1 ring-slate-200" />
    );
  }
  return (
    <div className="space-y-2.5">
      <p className="flex items-start gap-2 rounded-lg bg-slate-50 px-3 py-2 text-[12px] leading-[18px] text-ink-3 ring-1 ring-slate-200/70">
        <Info className="mt-px size-3.5 shrink-0" />
        {entry.pdf_status === "failed"
          ? <span>The PDF could not be produced for this version{entry.pdf_error ? ` (${entry.pdf_error})` : ""}. Below is the generated DOCX.</span>
          : <span>Showing the generated DOCX. PDF export activates once LibreOffice, a Gotenberg converter (<code className="figure">AFFIDAVIT_PDF_CONVERTER_URL</code>) or <code className="figure">CLOUDCONVERT_API_KEY</code> is configured on the server.</span>}
      </p>
      <DocxPreview url={entry.endpoints.docx.stream} />
    </div>
  );
}

function DocxPreview({ url }: { url: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    let live = true;
    const el = host.current;
    (async () => {
      try {
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const blob = await res.blob();
        const { renderAsync } = await import("docx-preview");
        if (!live || !el) return;
        el.replaceChildren();
        await renderAsync(blob, el, undefined, { className: "docx", inWrapper: true, breakPages: true, ignoreLastRenderedPageBreak: true,
          renderHeaders: true, renderFooters: true, useBase64URL: true });
        if (live) setState("ready");
      } catch {
        if (live) setState("error");
      }
    })();
    return () => { live = false; };
  }, [url]);
  return (
    <div className="relative h-[min(66dvh,50rem)] overflow-auto rounded-lg bg-slate-100 ring-1 ring-slate-200">
      {state === "loading" ? (
        <div className="absolute inset-0 grid place-items-center text-[12.5px] text-ink-3"><span className="flex items-center gap-2"><LoaderCircle className="size-4 animate-spin" /> Rendering preview…</span></div>
      ) : null}
      {state === "error" ? (
        <div className="absolute inset-0 grid place-items-center px-6 text-center text-[12.5px] text-rose-700">The preview could not be rendered. Download the DOCX to view it.</div>
      ) : null}
      <div ref={host} className="[&_.docx-wrapper]:!bg-transparent [&_.docx-wrapper]:!p-4 [&_.docx-wrapper>section.docx]:!mb-4 [&_.docx-wrapper>section.docx]:shadow-md" />
    </div>
  );
}
