"use client";

import { useMemo, useState, useTransition } from "react";
import { Check, CircleAlert, LoaderCircle, Save } from "lucide-react";
import { toast } from "sonner";
import { saveAffidavitPersonProfileAction } from "@/app/actions/affidavits";
import {
  CRM_FALLBACK, PERSON_DETAILS, PERSON_DETAIL_KEYS, PERSON_ROLES, emptyPersonProfile,
  type AffidavitStudentRow, type PersonDetail, type PersonDetailKey, type PersonProfile, type PersonProfileEntry, type PersonRole,
} from "@/lib/affidavits/registry";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/form";
import { IndianDateInput } from "@/components/ui/indian-date-input";
import { cn, formatDateIN, formatDateTime } from "@/lib/utils";
import { ParentOcrReviewDrawer, SensitiveInput, type ParentSlotKey } from "@/components/dms/parent-ocr-review-drawer";
import {
  PARENT_PROVENANCE_LABEL, SENSITIVE_FIELD_TYPE, parentDocTitle, type IdentityRole, type ParentFieldValue,
} from "@/lib/parent-ocr-model";
import { useCockpit } from "./context";

type Draft = Record<PersonDetailKey, string>;
const clean = (v: string) => v.replace(/\s+/g, " ").trim();
const toDraft = (p: PersonProfile): Draft => Object.fromEntries(PERSON_DETAIL_KEYS.map((k) => [k, p[k] ?? ""])) as Draft;
const same = (a: Draft, b: Draft) => PERSON_DETAIL_KEYS.every((k) => clean(a[k]) === clean(b[k]));
const filled = (d: Draft) => PERSON_DETAIL_KEYS.filter((k) => clean(d[k])).length;
const detailsFor = (role: PersonRole) => PERSON_DETAILS.filter((d) => !d.roles || d.roles.includes(role));
const SECTIONS: { key: PersonDetail["section"]; title: string }[] = [
  { key: "names", title: "Names as printed on each document" },
  { key: "identity", title: "Identity" },
  { key: "passport", title: "Passport" },
];

/** Client checks matching save_affidavit_person_profile (044); the server stays the authority. */
function checkDraft(d: Draft): Partial<Record<PersonDetailKey, string>> {
  const out: Partial<Record<PersonDetailKey, string>> = {};
  for (const detail of PERSON_DETAILS) {
    const v = clean(d[detail.key]);
    if (!v) continue;
    if (/[{}<>]/.test(v)) out[detail.key] = "Remove { } < > characters.";
    else if (detail.type !== "date" && v.length > detail.maxLength) out[detail.key] = `At most ${detail.maxLength} characters.`;
  }
  const aadhaar = clean(d.aadhaar_number).replace(/[\s-]/g, "");
  if (aadhaar && !/^\d{12}$/.test(aadhaar)) out.aadhaar_number = "12 digits.";
  const pan = clean(d.pan_number).toUpperCase();
  if (pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(pan)) out.pan_number = "Format ABCDE1234F.";
  const passport = clean(d.passport_number).replace(/\s/g, "").toUpperCase();
  if (passport && !/^[A-Z0-9]{5,20}$/.test(passport)) out.passport_number = "Letters and digits only (5–20).";
  if (d.passport_issue_date && d.passport_expiry_date && d.passport_expiry_date <= d.passport_issue_date) {
    out.passport_expiry_date = "Must be after the issue date.";
  }
  return out;
}

/**
 * 044 · Settings → Affidavit Generator → Saved Person Details: the Student's, Mother's and Father's details exactly as
 * printed on their documents. Every affidavit pre-fills from them first, then from the CRM profile (shown as the hint
 * under a blank field). Drafts are kept per person while switching tabs; Save Details writes only the active person.
 * 049 + 050: in every tab a detail read from that person's Aadhaar / PAN / own Passport (verified, or an unreviewed
 * high-confidence read) — or, for a parent's "Name as per Student's Passport", from the Student Passport — is shown
 * read-only with its provenance (it takes priority over the saved value) and is corrected through that document's Review
 * drawer. Identity numbers are masked until revealed.
 */
export function PersonDetails() {
  const { data, staffName } = useCockpit();
  const { available, profiles } = data.personDetails;
  const studentId = data.student.id;
  const crmRow = data.student as unknown as AffidavitStudentRow;

  const serverSaved = useMemo(() => {
    const out = Object.fromEntries(PERSON_ROLES.map((r) => [r.key, toDraft(emptyPersonProfile())])) as Record<PersonRole, Draft>;
    for (const p of profiles) out[p.person_role] = toDraft(p);
    return out;
  }, [profiles]);
  const meta = useMemo(() => new Map(profiles.map((p) => [p.person_role, p])), [profiles]);
  const [localSaved, setLocalSaved] = useState<Partial<Record<PersonRole, { draft: Draft; entry: Pick<PersonProfileEntry, "updated_at" | "updated_by"> }>>>({});
  const saved = (role: PersonRole) => localSaved[role]?.draft ?? serverSaved[role];

  const [active, setActive] = useState<PersonRole>("student");
  const [drafts, setDrafts] = useState<Partial<Record<PersonRole, Draft>>>({});
  const [errors, setErrors] = useState<Partial<Record<PersonDetailKey, string>>>({});
  const [justSaved, setJustSaved] = useState<PersonRole | null>(null);
  const [pending, start] = useTransition();
  const [review, setReview] = useState<ParentSlotKey | null>(null);
  const parentIdentity = data.parentIdentity;
  /** 049 + 050: the document value in force for a person's detail (null = none; the saved / CRM value applies). */
  const documentValue = (key: PersonDetailKey): ParentFieldValue | null => {
    if (!parentIdentity.available) return null;
    const r = parentIdentity.resolved[active].details[key];
    return r && (r.source === "ocr_verified" || r.source === "ocr_extracted") && r.value ? r : null;
  };
  // A parent's name on their OWN passport (no affidavit reads it). The Student's own passport name IS their passport_name.
  const ownPassportName = active !== "student" && parentIdentity.available ? parentIdentity.resolved[active].own.passport_holder_name : null;
  /** Whose document a value came from (a parent's passport_name is read from the Student Passport). */
  const sourceRole = (extractionId: string | null): IdentityRole =>
    parentIdentity.extractions.find((r) => r.id === extractionId)?.person_role ?? active;

  const draft = drafts[active] ?? saved(active);
  const dirty = (role: PersonRole) => !!drafts[role] && !same(drafts[role]!, saved(role));
  const lastSaved = localSaved[active]?.entry ?? meta.get(active);

  const setField = (key: PersonDetailKey, value: string) => {
    setJustSaved(null);
    setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));
    setDrafts((d) => ({ ...d, [active]: { ...(d[active] ?? saved(active)), [key]: value } }));
  };
  const reset = () => { setDrafts((d) => { const { [active]: _drop, ...rest } = d; void _drop; return rest; }); setErrors({}); };

  const save = () => {
    const role = active, values = draft;
    const local = checkDraft(values);
    if (Object.keys(local).length) { setErrors(local); return; }
    start(async () => {
      const details = Object.fromEntries(detailsFor(role).map((d) => [d.key, clean(values[d.key]) || null]));
      const res = await saveAffidavitPersonProfileAction({ studentId, personRole: role, details });
      if (!res.ok) { toast.error(res.error.message); return; }
      const row = res.data;
      setLocalSaved((s) => ({ ...s, [role]: { draft: toDraft(row as unknown as PersonProfile), entry: { updated_at: row.updated_at, updated_by: row.updated_by } } }));
      setDrafts((d) => { const { [role]: _drop, ...rest } = d; void _drop; return rest; });
      setJustSaved(role);
      toast.success(`${PERSON_ROLES.find((r) => r.key === role)!.label} details saved`);
    });
  };

  if (!available) {
    return (
      <p className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-[12.5px] text-amber-800">
        <CircleAlert className="size-4 shrink-0" /> Saved Person Details are unavailable until database migration 044 is applied.
      </p>
    );
  }

  /** The CRM value used when the field is left blank (priority 2), shown as the hint. */
  const crmHint = (key: PersonDetailKey, type: PersonDetail["type"]) => {
    const v = CRM_FALLBACK[active][key]?.(crmRow);
    if (!v) return undefined;
    return <>Blank uses the CRM profile: <span className="font-medium text-ink-2">{type === "date" ? formatDateIN(v) : v}</span></>;
  };

  const isDirty = dirty(active);
  return (
    <div className="rounded-xl ring-1 ring-slate-200/80 max-sm:rounded-none max-sm:ring-0">
      <div role="tablist" aria-label="Person" className="flex flex-wrap items-center gap-1 border-b border-slate-100 px-2.5 py-2 max-sm:grid max-sm:grid-cols-3 max-sm:gap-0 max-sm:rounded-lg max-sm:border-b-0 max-sm:bg-slate-100 max-sm:p-1">
        {PERSON_ROLES.map((r) => {
          const count = filled(saved(r.key));
          const selected = r.key === active;
          return (
            <button key={r.key} type="button" role="tab" aria-selected={selected} onClick={() => { setActive(r.key); setErrors({}); setJustSaved(null); }}
              className={cn("flex h-9 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition-colors max-sm:justify-center max-sm:rounded-md max-sm:text-[13.5px] sm:h-7",
                selected ? "bg-slate-900 text-white" : "text-ink-3 hover:bg-slate-100 hover:text-ink")}>
              {r.label}
              {dirty(r.key) ? <span title="Unsaved changes" className="size-1.5 rounded-full bg-amber-400" />
                : count ? <span title={`${count} details saved`} className={cn("tabular text-[11px] font-semibold", selected ? "text-white/70" : "text-emerald-600")}>{count}</span> : null}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" className="space-y-4 px-3 pb-3.5 pt-3 max-sm:space-y-5 max-sm:px-0 max-sm:pt-4 sm:px-3.5">
        {SECTIONS.map((section) => {
          const details = detailsFor(active).filter((d) => d.section === section.key);
          return (
            <section key={section.key} aria-label={section.title}>
              <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-4 max-sm:text-[13.5px] max-sm:normal-case max-sm:tracking-normal max-sm:text-ink-2">{section.title}</h4>
              <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
                {section.key === "passport" && ownPassportName?.value ? (
                  <Field label={`${PERSON_ROLES.find((r) => r.key === active)!.label}’s Name as per own Passport`} htmlFor={`pd-${active}-own-passport-name`}
                    aside={<ProvenanceCue source={ownPassportName.source} />}
                    hint={<>From {parentDocTitle(active, "passport")} · not the name on the student’s passport · <ReviewLink onClick={() => setReview({ role: active, doc: "passport" })} /></>}>
                    <Input id={`pd-${active}-own-passport-name`} value={ownPassportName.value} readOnly className="cursor-default bg-slate-50 text-ink-2" />
                  </Field>
                ) : null}
                {details.map((d) => {
                  const id = `pd-${active}-${d.key}`;
                  const label = d.label(active);
                  const sensitive = SENSITIVE_FIELD_TYPE[d.key];
                  const fromDoc = documentValue(d.key);
                  if (fromDoc?.document) {
                    const slot = { role: sourceRole(fromDoc.extractionId), doc: fromDoc.document };
                    const savedValue = clean(saved(active)[d.key]);
                    return (
                      <Field key={id} label={label} htmlFor={id} aside={<ProvenanceCue source={fromDoc.source} />}
                        className={d.type === "textarea" ? "sm:col-span-2" : undefined}
                        hint={<>From {parentDocTitle(slot.role, slot.doc)}{savedValue && savedValue !== fromDoc.value ? " · used instead of the saved value" : ""} · <ReviewLink onClick={() => setReview(slot)} /></>}>
                        {sensitive ? <SensitiveInput id={id} type={sensitive} value={fromDoc.value!} readOnly />
                          : d.type === "textarea" ? <Textarea id={id} value={fromDoc.value!} rows={2} readOnly className="min-h-16 cursor-default bg-slate-50 text-ink-2" />
                          : <Input id={id} value={d.type === "date" ? formatDateIN(fromDoc.value) : fromDoc.value!} readOnly className="cursor-default bg-slate-50 text-ink-2" />}
                      </Field>
                    );
                  }
                  const manual = clean(draft[d.key]) !== "" && clean(draft[d.key]) === clean(saved(active)[d.key]);
                  return (
                    <Field key={id} label={label} htmlFor={id} error={errors[d.key]} hint={crmHint(d.key, d.type)}
                      aside={manual ? <ProvenanceCue source="manual" /> : null}
                      className={d.type === "textarea" ? "sm:col-span-2" : undefined}>
                      {d.type === "date" ? (
                        <IndianDateInput id={id} value={draft[d.key]} onChange={(v) => setField(d.key, v)} invalid={!!errors[d.key]} aria-label={label} />
                      ) : d.type === "textarea" ? (
                        <Textarea id={id} value={draft[d.key]} rows={2} maxLength={d.maxLength} className="min-h-16" aria-invalid={errors[d.key] ? true : undefined}
                          onChange={(e) => setField(d.key, e.target.value)} />
                      ) : sensitive ? (
                        <SensitiveInput id={id} type={sensitive} value={draft[d.key]} placeholder={d.placeholder} invalid={!!errors[d.key]}
                          onChange={(v) => setField(d.key, v)} />
                      ) : (
                        <Input id={id} value={draft[d.key]} maxLength={d.maxLength} autoComplete="off" spellCheck={false} placeholder={d.placeholder}
                          aria-invalid={errors[d.key] ? true : undefined} onChange={(e) => setField(d.key, e.target.value)} />
                      )}
                    </Field>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-3 py-2.5 max-sm:px-0 max-sm:pt-3 max-sm:[&>button]:h-11 max-sm:[&>button]:w-full sm:px-3.5">
        <p className="min-w-0 flex-1 basis-40 text-[12px] text-ink-3">
          {isDirty ? <span className="text-amber-700">Unsaved changes</span>
            : justSaved === active ? <span className="inline-flex items-center gap-1 text-emerald-700"><Check className="size-3.5" /> Saved</span>
              : lastSaved ? <>Updated <time className="tabular" dateTime={lastSaved.updated_at}>{formatDateTime(lastSaved.updated_at)}</time>{staffName(lastSaved.updated_by) ? ` · ${staffName(lastSaved.updated_by)}` : ""}</>
                : "Blank fields are fine — affidavits then use the CRM profile or ask for the value."}
        </p>
        {isDirty ? <Button size="xs" variant="ghost" onClick={reset} disabled={pending}>Discard</Button> : null}
        <Button size="xs" onClick={save} disabled={!isDirty || pending}>
          {pending ? <LoaderCircle className="animate-spin" /> : <Save />} {pending ? "Saving…" : "Save Details"}
        </Button>
      </div>
      <ParentOcrReviewDrawer slot={review} onClose={() => setReview(null)} />
    </div>
  );
}

const CUE_TONE: Record<string, string> = { ocr_verified: "text-emerald-700", ocr_extracted: "text-sky-700", manual: "text-ink-3", crm: "text-ink-3" };
/** Subtle provenance cue (≡ the Affidavit Generator review card). */
function ProvenanceCue({ source }: { source: ParentFieldValue["source"] }) {
  const label = PARENT_PROVENANCE_LABEL[source];
  return label ? <span className={cn("text-[11px] font-medium", CUE_TONE[source])}>{label}</span> : null;
}
function ReviewLink({ onClick }: { onClick: () => void }) {
  return <button type="button" onClick={onClick} className="-my-1 inline-flex py-1 max-sm:-my-2 max-sm:py-2 font-medium text-blue-600 hover:text-blue-700 hover:underline">Review</button>;
}
