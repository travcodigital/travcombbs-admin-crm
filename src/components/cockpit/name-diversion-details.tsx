"use client";

import { useMemo, useState, useTransition } from "react";
import { Check, CircleAlert, LoaderCircle, Save } from "lucide-react";
import { toast } from "sonner";
import { saveNameDiversionProfileAction } from "@/app/actions/affidavits";
import {
  NAME_DIVERSION_DOCUMENTS, NAME_DIVERSION_NAME_MAX, NAME_DIVERSION_ROLES, emptyNameDiversionNames,
  type NameDiversionDocKey, type NameDiversionNames, type NameDiversionProfileEntry, type NameDiversionRole,
} from "@/lib/affidavits/registry";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { cn, formatDateTime } from "@/lib/utils";
import { useCockpit } from "./context";

type Draft = Record<NameDiversionDocKey, string>;
const clean = (v: string) => v.replace(/\s+/g, " ").trim();
const toDraft = (names: NameDiversionNames): Draft =>
  Object.fromEntries(NAME_DIVERSION_DOCUMENTS.map((d) => [d.key, names[d.key] ?? ""])) as Draft;
const sameNames = (a: Draft, b: Draft) => NAME_DIVERSION_DOCUMENTS.every((d) => clean(a[d.key]) === clean(b[d.key]));
const savedCount = (d: Draft) => NAME_DIVERSION_DOCUMENTS.filter((x) => clean(d[x.key])).length;

/**
 * 043 · Settings → Affidavit Generator → Name Diversion Details: each person's name exactly as recorded on their
 * Passport, Aadhaar Card, PAN Card and Bank Statement. Entered once, reused by every Name Diversion affidavit.
 * Drafts are kept per person while switching tabs; Save Details writes only the active person.
 */
export function NameDiversionDetails() {
  const { data, staffName } = useCockpit();
  const { available, profiles } = data.nameDiversion;
  const studentId = data.student.id;

  /** Last saved values per person (server data, replaced by the save result until the page data refreshes). */
  const serverSaved = useMemo(() => {
    const out = Object.fromEntries(NAME_DIVERSION_ROLES.map((r) => [r.key, toDraft(emptyNameDiversionNames())])) as Record<NameDiversionRole, Draft>;
    for (const p of profiles) out[p.person_role] = toDraft(p);
    return out;
  }, [profiles]);
  const meta = useMemo(() => new Map(profiles.map((p) => [p.person_role, p])), [profiles]);
  const [localSaved, setLocalSaved] = useState<Partial<Record<NameDiversionRole, { draft: Draft; entry: Pick<NameDiversionProfileEntry, "updated_at" | "updated_by"> }>>>({});
  const saved = (role: NameDiversionRole) => localSaved[role]?.draft ?? serverSaved[role];

  const [active, setActive] = useState<NameDiversionRole>("student");
  const [drafts, setDrafts] = useState<Partial<Record<NameDiversionRole, Draft>>>({});
  const [errors, setErrors] = useState<Partial<Record<NameDiversionDocKey, string>>>({});
  const [justSaved, setJustSaved] = useState<NameDiversionRole | null>(null);
  const [pending, start] = useTransition();

  const draft = drafts[active] ?? saved(active);
  const dirty = (role: NameDiversionRole) => !!drafts[role] && !sameNames(drafts[role]!, saved(role));
  const lastSaved = localSaved[active]?.entry ?? meta.get(active);

  const setField = (key: NameDiversionDocKey, value: string) => {
    setJustSaved(null);
    setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));
    setDrafts((d) => ({ ...d, [active]: { ...(d[active] ?? saved(active)), [key]: value } }));
  };
  const reset = () => { setDrafts((d) => { const { [active]: _drop, ...rest } = d; void _drop; return rest; }); setErrors({}); };

  const save = () => {
    const role = active, values = draft;
    const local: Partial<Record<NameDiversionDocKey, string>> = {};
    for (const d of NAME_DIVERSION_DOCUMENTS) {
      const v = clean(values[d.key]);
      if (v.length > NAME_DIVERSION_NAME_MAX) local[d.key] = `At most ${NAME_DIVERSION_NAME_MAX} characters.`;
      else if (/[{}<>]/.test(v)) local[d.key] = "Remove { } < > characters.";
    }
    if (Object.keys(local).length) { setErrors(local); return; }
    start(async () => {
      const res = await saveNameDiversionProfileAction({
        studentId, personRole: role, passportName: clean(values.passport_name) || null, aadhaarName: clean(values.aadhaar_name) || null,
        panName: clean(values.pan_name) || null, bankStatementName: clean(values.bank_statement_name) || null,
      });
      if (!res.ok) { toast.error(res.error.message); return; }
      const row = res.data;
      setLocalSaved((s) => ({ ...s, [role]: { draft: toDraft(row), entry: { updated_at: row.updated_at, updated_by: row.updated_by } } }));
      setDrafts((d) => { const { [role]: _drop, ...rest } = d; void _drop; return rest; });
      setJustSaved(role);
      toast.success(`${NAME_DIVERSION_ROLES.find((r) => r.key === role)!.label} name details saved`);
    });
  };

  if (!available) {
    return (
      <p className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-[12.5px] text-amber-800">
        <CircleAlert className="size-4 shrink-0" /> Name Diversion Details are unavailable until database migration 043 is applied.
      </p>
    );
  }

  const isDirty = dirty(active);
  return (
    <div className="rounded-xl ring-1 ring-slate-200/80">
      <div role="tablist" aria-label="Person" className="flex flex-wrap items-center gap-1 border-b border-slate-100 px-2.5 py-2">
        {NAME_DIVERSION_ROLES.map((r) => {
          const count = savedCount(saved(r.key));
          const selected = r.key === active;
          return (
            <button key={r.key} type="button" role="tab" aria-selected={selected} onClick={() => { setActive(r.key); setErrors({}); setJustSaved(null); }}
              className={cn("flex h-7 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition-colors",
                selected ? "bg-slate-900 text-white" : "text-ink-3 hover:bg-slate-100 hover:text-ink")}>
              {r.label}
              {dirty(r.key) ? <span title="Unsaved changes" className="size-1.5 rounded-full bg-amber-400" />
                : count ? <span title={`${count} of 4 names saved`} className={cn("tabular text-[11px] font-semibold", selected ? "text-white/70" : "text-emerald-600")}>{count}</span> : null}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" className="grid gap-x-4 gap-y-3 px-3.5 pb-3 pt-3 sm:grid-cols-2">
        {NAME_DIVERSION_DOCUMENTS.map((d) => {
          const id = `nd-${active}-${d.key}`;
          return (
            <Field key={id} label={d.label} htmlFor={id} error={errors[d.key]}>
              <Input id={id} value={draft[d.key]} maxLength={NAME_DIVERSION_NAME_MAX} autoComplete="off" spellCheck={false}
                placeholder={`Exactly as printed on the ${d.document}`} aria-invalid={errors[d.key] ? true : undefined}
                onChange={(e) => setField(d.key, e.target.value)} />
            </Field>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-3.5 py-2.5">
        <p className="min-w-0 flex-1 text-[12px] text-ink-3">
          {isDirty ? <span className="text-amber-700">Unsaved changes</span>
            : justSaved === active ? <span className="inline-flex items-center gap-1 text-emerald-700"><Check className="size-3.5" /> Saved</span>
              : lastSaved ? <>Updated <time className="tabular" dateTime={lastSaved.updated_at}>{formatDateTime(lastSaved.updated_at)}</time>{staffName(lastSaved.updated_by) ? ` · ${staffName(lastSaved.updated_by)}` : ""}</>
                : "Blank fields are fine — only recorded names are used."}
        </p>
        {isDirty ? <Button size="xs" variant="ghost" onClick={reset} disabled={pending}>Discard</Button> : null}
        <Button size="xs" onClick={save} disabled={!isDirty || pending}>
          {pending ? <LoaderCircle className="animate-spin" /> : <Save />} {pending ? "Saving…" : "Save Details"}
        </Button>
      </div>
    </div>
  );
}
