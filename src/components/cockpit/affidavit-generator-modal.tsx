"use client";

import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { ArrowLeft, Check, CircleAlert, Download, FilePen, Info, LoaderCircle, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { generateStudentAffidavit, prepareAffidavitData } from "@/app/actions/affidavits";
import type { PreparedAffidavit } from "@/lib/affidavits/generator";
import {
  AFFIDAVIT_RULE_LABELS, AFFIDAVIT_TEMPLATES, getAffidavitTemplate, switchAffidavitSelection, validateAffidavitValues,
  type AffidavitFieldGroup, type AffidavitHistoryEntry, type AffidavitTemplate, type ResolvedAffidavitField,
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
      className="rounded-full bg-slate-100 px-1.5 py-px text-[10.5px] font-semibold uppercase tracking-[0.04em] text-ink-3 max-sm:text-[11.5px] max-sm:font-medium max-sm:normal-case max-sm:tracking-normal">{r.label}</span>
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
    <div className="flex min-h-[min(34rem,calc(92dvh-6rem))] flex-col sm:min-h-[min(34rem,calc(100dvh-9rem))]">
      <div className="flex-1 px-4 py-4 sm:px-5">{children}</div>
      <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-line-soft bg-surface px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5 sm:pb-3 max-sm:[&>button]:h-10 max-sm:[&>a]:h-10">{footer}</div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ Step 1
function PickStep({ onSelect, onCancel }: { onSelect: (slug: string) => void; onCancel: () => void }) {
  return (
    <StepFrame footer={<><span className="flex-1" /><Button variant="secondary" size="sm" onClick={onCancel}>Cancel</Button></>}>
      <ul className="grid gap-2 sm:grid-cols-2 max-sm:-my-2 max-sm:gap-0 max-sm:divide-y max-sm:divide-slate-100">
        {AFFIDAVIT_TEMPLATES.map((t) => (
          <li key={t.slug} className="flex items-start gap-3 rounded-xl px-3 py-3 ring-1 max-sm:items-center max-sm:rounded-none max-sm:px-0 max-sm:py-3.5 max-sm:ring-0 sm:px-3.5 ring-slate-200/80 transition-colors hover:bg-slate-50/70">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="text-[13.5px] font-semibold text-ink max-sm:text-[14.5px]">{t.label}</h3>
                <RulePill rule={t.dmsRule} />
              </div>
              <p className="mt-0.5 line-clamp-2 text-[12px] leading-[17px] text-ink-3 max-sm:text-[12.5px] max-sm:leading-[18px]">{t.description}</p>
            </div>
            <Button size="xs" variant="secondary" className="max-sm:h-9 max-sm:px-3.5 max-sm:text-[13px]" onClick={() => onSelect(t.slug)}>Select</Button>
          </li>
        ))}
      </ul>
    </StepFrame>
  );
}

// ------------------------------------------------------------------------------------------------ Step 2
const GROUPS: { title: string; groups: AffidavitFieldGroup[] }[] = [
  { title: "Deponent / Parent", groups: ["parent"] },
  { title: "Student", groups: ["student"] },
  { title: "University", groups: ["university"] },
  { title: "Notary & Signature", groups: ["document"] },
];

function ReviewStep({ studentId, template, seed, onBack, backLabel, onCancel, onGenerated }: {
  studentId: string; template: AffidavitTemplate; seed: Record<string, string> | null;
  onBack: () => void; backLabel: string; onCancel: () => void; onGenerated: (entry: AffidavitHistoryEntry) => void;
}) {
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
      // Regenerate: the earlier version's values (for the person chosen then); anything it lacks takes that person's pre-fill.
      const presets = res.data.presets;
      const selection = presets && seed?.[presets.key] && presets.options[seed[presets.key]] ? seed[presets.key] : null;
      const base = selection && presets ? presets.options[selection].values : Object.fromEntries(res.data.fields.map((f) => [f.key, f.value]));
      const initial: Record<string, string> = Object.fromEntries(res.data.fields.map((f) => [f.key, seed && typeof seed[f.key] === "string" ? seed[f.key] : base[f.key] ?? ""]));
      const check = validateAffidavitValues(template, initial);
      const activeNow = selection && presets ? presets.options[selection].active : Object.fromEntries(res.data.fields.map((f) => [f.key, f.active]));
      setPrepared(res.data);
      setValues(initial);
      setFocusKeys(res.data.fields.filter((f) => f.required && activeNow[f.key] !== false && f.key !== presets?.key
        && (check.missingRequiredFields.includes(f.key) || check.errors[f.key])).map((f) => f.key));
    }).catch(() => live && setLoadError("The affidavit data could not be loaded. Please retry."));
    return () => { live = false; };
  }, [studentId, template, seed]);

  const check = useMemo(() => validateAffidavitValues(template, values), [template, values]);
  const valid = !!prepared && check.missingRequiredFields.length === 0 && Object.keys(check.errors).length === 0;
  const presets = prepared?.presets ?? null;
  const fieldError = (f: ResolvedAffidavitField): string | undefined => {
    if (serverErrors[f.key]) return serverErrors[f.key];
    // The person selector's own checks (e.g. "the NOC is sworn by a parent") show at once.
    if (f.key === presets?.key && check.errors[f.key]) return check.errors[f.key];
    if (!touched.has(f.key) && !attempted) return undefined;
    if (check.missingRequiredFields.includes(f.key)) return "Required.";
    return check.errors[f.key];
  };

  /** The fields as they stand for the person currently selected (label, pre-fill, source, whether used at all). */
  const option = presets ? presets.options[values[presets.key]] : undefined;
  const view = (f: ResolvedAffidavitField): ResolvedAffidavitField => (option
    ? { ...f, label: option.labels[f.key] ?? f.label, value: option.values[f.key] ?? "", source: option.sources[f.key] ?? "manual", active: option.active[f.key] ?? true }
    : f);

  /** Choosing another person swaps every untouched pre-fill for that person's; values staff typed are kept. */
  const setValue = (key: string, value: string) => {
    setServerErrors((e) => { if (!e[key]) return e; const { [key]: _drop, ...rest } = e; void _drop; return rest; });
    setValues((prev) => (presets && key === presets.key ? switchAffidavitSelection(presets, prev, value) : { ...prev, [key]: value }));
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
      <Button variant="secondary" size="sm" className="max-sm:hidden" onClick={onCancel}>Cancel</Button>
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

  const fields = prepared.fields.map(view).filter((f) => f.active);
  const selector = presets ? fields.find((f) => f.key === presets.key) ?? null : null;
  const focus = fields.filter((f) => focusKeys.includes(f.key) && f !== selector);
  const rest = fields.filter((f) => !focusKeys.includes(f.key) && f !== selector);
  const renderField = (f: ResolvedAffidavitField) => (
    <AffidavitFieldInput key={f.key} field={f} value={values[f.key] ?? ""} error={fieldError(f)}
      onChange={(v) => setValue(f.key, v)} onBlur={() => touch(f.key)} />
  );

  return (
    <StepFrame footer={footer}>
      <div className="space-y-5">
        <p className="text-[12.5px] leading-5 text-ink-3">{template.description}</p>
        {selector ? (
          <section aria-label="Person" className="rounded-xl bg-slate-50/70 p-3.5 ring-1 ring-slate-200/80 max-sm:rounded-none max-sm:bg-transparent max-sm:p-0 max-sm:ring-0">
            <div className="grid gap-x-4 sm:grid-cols-2">{renderField(selector)}</div>
            <p className="mt-2 text-[12px] leading-[17px] text-ink-3">Switching fills in that person’s saved details; anything you typed is kept.</p>
          </section>
        ) : null}
        {focus.length ? (
          <section aria-labelledby="aff-required" className="rounded-xl bg-amber-50/50 p-4 ring-1 ring-amber-200/70 max-sm:rounded-none max-sm:border-t max-sm:border-slate-100 max-sm:bg-transparent max-sm:px-0 max-sm:pb-0 max-sm:ring-0">
            <h3 id="aff-required" className="flex items-center gap-1.5 text-[13px] font-semibold text-amber-900 max-sm:text-[14.5px]">
              <FilePen className="size-4" /> Required Details to Complete
              <span className="tabular ml-1 rounded-full bg-amber-100 px-1.5 text-[11px] font-semibold text-amber-800">{focus.length}</span>
            </h3>
            <p className="mb-3 mt-0.5 text-[12px] text-amber-800/80">Not in Saved Person Details or the CRM profile — enter them exactly as on the official records.</p>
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
              <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-4 max-sm:text-[14px] max-sm:normal-case max-sm:tracking-normal max-sm:text-ink max-sm:text-[14.5px]">{g.title}</h3>
              <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">{fields.map(renderField)}</div>
            </section>
          );
        })}
        <p className="flex items-center gap-1.5 text-[12px] text-ink-4"><Info className="size-3.5" /> Edits here apply only to this affidavit — they never change the CRM profile or the Saved Person Details.</p>
      </div>
    </StepFrame>
  );
}

/** Where a pre-fill came from (049: parent documents read by OCR come first). */
const AFFIDAVIT_SOURCE_LABEL = {
  ocr_verified: "Verified document", ocr_extracted: "Read from document · unreviewed", saved: "Saved details", crm: "From profile",
} as const;

function AffidavitFieldInput({ field, value, error, onChange, onBlur }: {
  field: ResolvedAffidavitField; value: string; error?: string; onChange: (value: string) => void; onBlur: () => void;
}) {
  const id = `aff-${field.key}`;
  const prefilled = field.source !== "manual";
  // 049: an unreviewed document read is marked apart from verified / saved values; any edit applies to this affidavit only.
  const aside = prefilled && value === field.value
    ? <span className={cn("text-[11px] font-medium", field.source === "ocr_extracted" ? "text-sky-700" : "text-emerald-700")}
        title={field.source === "ocr_extracted" ? "Read from the identity document and not reviewed yet — verify it in Stage 01 · Document Collection" : undefined}>
        {AFFIDAVIT_SOURCE_LABEL[field.source as Exclude<typeof field.source, "manual">] ?? "From profile"}</span>
    : prefilled ? <span className="text-[11px] font-medium text-amber-700">Edited</span> : null;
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
        className="h-[min(60dvh,52rem)] w-full rounded-lg bg-slate-100 sm:h-[min(70dvh,52rem)] ring-1 ring-slate-200" />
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
        // experimental: tab stops (signature lines) are laid out as in Word.
        await renderAsync(blob, el, undefined, { className: "docx", inWrapper: true, breakPages: true, ignoreLastRenderedPageBreak: true,
          renderHeaders: true, renderFooters: true, useBase64URL: true, experimental: true });
        if (live) setState("ready");
      } catch {
        if (live) setState("error");
      }
    })();
    return () => { live = false; };
  }, [url]);
  return (
    <div className="relative h-[min(58dvh,50rem)] overflow-auto overscroll-contain rounded-lg sm:h-[min(66dvh,50rem)] bg-slate-100 ring-1 ring-slate-200">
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
