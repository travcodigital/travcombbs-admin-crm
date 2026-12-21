"use client";

/**
 * 049 + 050 + 051 · Identity OCR in the Student Profile: the status chip on each Student / Mother / Father Aadhaar · PAN · Passport slot
 * (and the Student's Class 12th Marksheet)
 * of Stage 1 → Document Collection, and the review drawer (compare with the original, correct, Save & Verify).
 * State comes only from `data.parentIdentity` (cockpit loader, live via Realtime on student_parent_doc_extractions);
 * nothing here recomputes or caches extraction state. Identity numbers are masked unless staff reveal them on purpose,
 * and no value is ever logged.
 */
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, FileText, LoaderCircle, RotateCcw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { saveVerifiedParentOcr } from "@/app/actions/parent-ocr";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/form";
import { IndianDateInput } from "@/components/ui/indian-date-input";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";
import { useCockpit } from "@/components/cockpit/context";
import { emitParentOcrChange } from "@/lib/crm-sync-bus";
import type { DmsFile, Item } from "@/lib/dms";
import {
  PARENT_DATE_FIELDS, PARENT_DOC_LABEL, PARENT_LONG_FIELDS, PARENT_ROLE_LABEL, SENSITIVE_FIELD_TYPE,
  checkParentReview, identityDocFields, identityReviewLabel, maskSensitiveId, parentDocTitle, parentFieldCue, parentInlineId, parentOcrChip, parentReviewDraft, parentSlot,
  parentVerifiedPayload, type ParentDocExtraction, type IdentityDocType, type ParentOcrChip, type IdentityRole, type SensitiveIdType,
} from "@/lib/parent-ocr-model";
import { cn, formatDateIN, formatDateTime } from "@/lib/utils";
import { openStoredFile } from "./file-actions";

export type ParentSlotKey = { role: IdentityRole; doc: IdentityDocType };

/** The 049/050 tag of a checklist item (null = not an identity document slot). */
export function parentSlotOf(item: Pick<Item, "parent_identity_role" | "parent_identity_doc">): ParentSlotKey | null {
  return item.parent_identity_role && item.parent_identity_doc ? { role: item.parent_identity_role, doc: item.parent_identity_doc } : null;
}

const CHIP_TONE: Record<ParentOcrChip["tone"], string> = {
  slate: "bg-slate-100 text-slate-600", emerald: "bg-emerald-50 text-emerald-700", amber: "bg-amber-50 text-amber-800", blue: "bg-sky-50 text-sky-700",
};
export function ParentOcrChipView({ chip, busy }: { chip: ParentOcrChip; busy?: boolean }) {
  const label = busy ? "Extracting…" : chip.label;
  if (!label) return null;
  const quiet = busy || chip.state === "pending";
  return <span className={cn("inline-flex h-[20px] shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] font-semibold", CHIP_TONE[busy ? "slate" : chip.tone], chip.state === "failed" && "font-medium text-slate-500")}>
    {quiet ? <LoaderCircle className="size-3 animate-spin" /> : chip.state === "verified" ? <ShieldCheck className="size-3" /> : null}
    {label}
  </span>;
}

/** Retry / first read of the CURRENT file through the 60 s route (never a second upload). Returns true when stored. */
async function readParentDocument(studentId: string, dmsFileId: string, slot: ParentSlotKey): Promise<boolean> {
  try {
    const res = await fetch("/api/ocr/parent-identity", {
      method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
      body: JSON.stringify({ studentId, dmsFileId, personRole: slot.role, documentType: slot.doc }),
    });
    const body = await res.json().catch(() => null) as { ok: boolean; data?: { warning: string | null }; error?: { message: string } } | null;
    if (!body?.ok) { toast.error(body?.error?.message ?? "The document could not be read. Retry, or enter the details manually."); return false; }
    if (body.data?.warning) toast.warning(body.data.warning);
    else toast.success(`${parentDocTitle(slot.role, slot.doc)} read`, { description: "Review the details before they are verified." });
    return true;
  } catch {
    toast.error("The document could not be read. Check the connection and retry.");
    return false;
  } finally {
    // The route does not revalidate: refresh this tab and the others (the row also arrives through Realtime).
    emitParentOcrChange(studentId, { refreshed: false });
  }
}

const quietBtn = "inline-flex h-9 sm:h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11.5px] font-semibold text-blue-600 max-sm:-mr-1.5 max-sm:text-[13px] max-sm:font-medium transition-colors duration-150 hover:bg-blue-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-3";

/**
 * One line under a parent document slot: OCR chip · masked number · Review / Review changes · Retry OCR. Renders
 * nothing for other items or while the slot holds no file and no read.
 */
export function ParentOcrStatusLine({ item, files, className }: { item: Item; files: DmsFile[]; className?: string }) {
  const { data } = useCockpit();
  const slotKey = parentSlotOf(item);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!slotKey || !data.parentIdentity.available) return null;
  const rows = parentSlot(data.parentIdentity.extractions, slotKey.role, slotKey.doc);
  const current = files.filter(f => f.is_current && f.file_kind === "original")
    .sort((a, b) => b.uploaded_at.localeCompare(a.uploaded_at))[0] ?? null;
  const chip = parentOcrChip(rows, Boolean(current));
  if (!current && !rows.latest && !rows.verified) return null;
  // A file registered moments ago in this tab: its read was queued with the upload (pending row in the same
  // transaction) and arrives with the refresh — show it as reading, never offer a second read meanwhile.
  const catchingUp = Boolean(current && rows.latest?.dms_file_id !== current.id && !data.dmsFiles.some(f => f.id === current.id));
  if (catchingUp) return <div className={cn("flex min-w-0 items-center", className)}><ParentOcrChipView chip={{ ...chip, state: "pending", label: "Extracting…", tone: "slate" }} /></div>;
  const masked = busy ? "" : parentInlineId(rows, slotKey.doc);
  // Retry reads the file the failed row belongs to; a first read takes the newest current file.
  const target = rows.latest?.dms_file_id ?? current?.id ?? null;

  async function retry() {
    if (!target || busy) return;
    setBusy(true);
    await readParentDocument(data.student.id, target, slotKey!).finally(() => setBusy(false));
  }

  return <div className={cn("flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 max-sm:min-h-9 max-sm:gap-x-2", className)}>
    <ParentOcrChipView chip={chip} busy={busy} />
    {masked && <span className="figure text-[11.5px] text-ink-3 max-sm:text-[12.5px]" title="Masked — open Review to see the full number">{masked}</span>}
    {chip.replaced && !busy && <span className="text-[11.5px] text-ink-4">New upload · verified details stay in use until approved</span>}
    <span className="flex-1" />
    {chip.retry && !busy && target && <button type="button" className={quietBtn} onClick={retry}><RotateCcw /> {chip.retry}</button>}
    {chip.review && !busy && <button type="button" className={quietBtn} onClick={() => setOpen(true)}>{chip.review}</button>}
    <ParentOcrReviewDrawer slot={open ? slotKey : null} onClose={() => setOpen(false)} />
  </div>;
}

// ---------------------------------------------------------------------------------------------------------------- drawer
/** Opens for one person × document (null = closed). Esc / backdrop close; nothing is saved without Save & Verify. */
export function ParentOcrReviewDrawer({ slot, onClose }: { slot: ParentSlotKey | null; onClose: () => void }) {
  const { data } = useCockpit();
  const [shown, setShown] = useState<ParentSlotKey | null>(slot);
  // Keep the last slot while the close animation plays.
  if (slot && (slot.role !== shown?.role || slot.doc !== shown?.doc)) setShown(slot);
  const active = slot ?? shown;
  const rows = active ? parentSlot(data.parentIdentity.extractions, active.role, active.doc) : { latest: null, verified: null };
  const chip = parentOcrChip(rows);
  return <SlideOverDrawer open={Boolean(slot)} onClose={onClose} width="form"
    title={active ? <span className="flex flex-wrap items-center gap-2">{PARENT_ROLE_LABEL[active.role]} · {PARENT_DOC_LABEL[active.doc]}<ParentOcrChipView chip={chip} /></span> : ""}
    description={active ? (active.doc === "marksheet" ? "The student’s name exactly as printed on the marksheet — keep its spelling, initials and spacing. Never a parent’s name."
      : active.doc !== "passport" ? "Check every value against the original, correct it, then Save & Verify."
      : active.role === "student" ? "Front data page, plus the printed last page (address and parents’ names) when it is included — leave those blank if it is not."
        : "The parent’s own passport — separate from the name as printed on the student’s passport.") : undefined}>
    {active && <ReviewBody key={`${rows.latest?.id ?? "none"}:${rows.latest?.updated_at ?? ""}`} slot={active} latest={rows.latest} verified={rows.verified} onDone={onClose} />}
  </SlideOverDrawer>;
}

function ReviewBody({ slot, latest, verified, onDone }: { slot: ParentSlotKey; latest: ParentDocExtraction | null; verified: ParentDocExtraction | null; onDone: () => void }) {
  const { data, staffName } = useCockpit();
  const doc = slot.doc;
  const role = slot.role;
  const keys = identityDocFields(doc, role) as readonly string[];
  const [draft, setDraft] = useState(() => parentReviewDraft(doc, latest, role));
  const [attempted, setAttempted] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const file = latest ? data.dmsFiles.find(f => f.id === latest.dms_file_id) ?? null : null;
  const compare = verified && latest && verified.id !== latest.id ? verified : null;
  const check = checkParentReview(doc, draft, data.today, role);
  const initial = parentReviewDraft(doc, latest, role);
  const unchanged = keys.every(k => (draft[k] ?? "").trim() === (initial[k] ?? "").trim());
  const alreadyVerified = latest?.status === "verified";

  if (!latest) return <p className="rounded-lg bg-slate-50 px-3 py-2.5 text-[12.5px] text-ink-3">Upload the document in Stage 01 · Document Collection first; its details are read automatically.</p>;

  const save = () => {
    setAttempted(true);
    setServerError(null);
    if (!check.valid || latest.status === "pending") return;
    start(async () => {
      const res = await saveVerifiedParentOcr(data.student.id, latest.id, parentVerifiedPayload(doc, draft, role));
      if (!res.ok) { setServerError(res.error.message); toast.error(res.error.message); return; }
      emitParentOcrChange(data.student.id, { refreshed: true });
      toast.success(`${parentDocTitle(slot.role, doc)} verified`, { description: "Affidavits now pre-fill from these details · logged to Activity (field names only)" });
      onDone();
    });
  };

  return <div className="space-y-4">
    {file && <OriginalFile file={file} />}
    {latest.status === "pending" && <Notice tone="slate"><LoaderCircle className="size-3.5 animate-spin" /> Reading the document… the details appear here automatically.</Notice>}
    {latest.status === "failed" && <Notice tone="slate">The document could not be read automatically. Enter the details exactly as printed, or use Retry OCR on the document.</Notice>}
    {compare && <Notice tone="amber">A newer file was uploaded. The details verified on {formatDateIN(compare.verified_at)} stay in use until you approve these. Earlier values are shown under each field.</Notice>}

    <div className="grid gap-x-4 gap-y-3.5 sm:grid-cols-2">
      {keys.map(k => {
        const id = `pocr-${slot.role}-${doc}-${k}`;
        const cue = parentFieldCue(latest, k);
        const error = attempted ? check.errors[k] : undefined;
        const before = compare?.verified_fields?.[k] ?? null;
        const sensitive = SENSITIVE_FIELD_TYPE[k];
        const differs = before !== null && before !== (draft[k] ?? "").trim();
        return <Field key={k} label={identityReviewLabel(role, k)} htmlFor={id} error={error}
          className={PARENT_LONG_FIELDS.has(k) || k.endsWith("_name") ? "sm:col-span-2" : undefined}
          aside={cue ? <span className="text-[11px] font-medium text-amber-700">{cue}</span> : null}
          hint={compare ? <span className={cn(differs ? "text-amber-800" : "text-ink-4")}>
            Verified earlier: {before === null ? "—" : <span className={sensitive ? "figure" : undefined}>{sensitive ? maskSensitiveId(before, sensitive) : PARENT_DATE_FIELDS.has(k) ? formatDateIN(before) : before}</span>}
            {before !== null && !differs ? " · same" : ""}
          </span> : undefined}>
          {PARENT_DATE_FIELDS.has(k) ? (
            <IndianDateInput id={id} value={draft[k] ?? ""} invalid={!!error} aria-label={identityReviewLabel(role, k)}
              disabled={latest.status === "pending"} onChange={v => setDraft(d => ({ ...d, [k]: v }))} />
          ) : PARENT_LONG_FIELDS.has(k) ? (
            <Textarea id={id} rows={2} maxLength={400} className="min-h-16" value={draft[k] ?? ""} disabled={latest.status === "pending"} aria-invalid={error ? true : undefined}
              onChange={e => setDraft(d => ({ ...d, [k]: e.target.value }))} />
          ) : sensitive ? (
            <SensitiveInput id={id} type={sensitive} value={draft[k] ?? ""} invalid={!!error} disabled={latest.status === "pending"}
              onChange={v => setDraft(d => ({ ...d, [k]: v }))} />
          ) : (
            <Input id={id} value={draft[k] ?? ""} maxLength={k === "nationality" ? 60 : 120} autoComplete="off" spellCheck={false} disabled={latest.status === "pending"}
              aria-invalid={error ? true : undefined} onChange={e => setDraft(d => ({ ...d, [k]: e.target.value }))} />
          )}
        </Field>;
      })}
    </div>

    {attempted && check.empty && <p role="alert" className="text-[12.5px] text-rose-700">Enter at least one detail from the document.</p>}
    {serverError && <p role="alert" className="text-[12.5px] text-rose-700">{serverError}</p>}

    <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 max-lg:sticky max-lg:bottom-0 max-lg:z-10 max-lg:-mx-4 max-lg:-mb-4 max-lg:bg-white max-lg:px-4 max-lg:pb-[max(1rem,env(safe-area-inset-bottom))] max-lg:sm:-mx-5 max-lg:sm:px-5">
      <p className="min-w-0 flex-1 basis-full text-[11.5px] leading-4 text-ink-3 min-[480px]:basis-0">
        {alreadyVerified && latest.verified_at
          ? <>Verified {formatDateTime(latest.verified_at)}{staffName(latest.verified_by) ? ` · ${staffName(latest.verified_by)}` : ""}. Saving changes logs the corrected field names.</>
          : "Saved values pre-fill new affidavits. Affidavits already generated never change."}
      </p>
      <Button size="sm" variant="secondary" onClick={onDone} disabled={pending} className="max-sm:h-11 max-sm:flex-1">Cancel</Button>
      <Button size="sm" className="max-sm:h-11 max-sm:flex-[2]" onClick={save} disabled={pending || latest.status === "pending" || (alreadyVerified && unchanged)}>
        {pending ? <LoaderCircle className="animate-spin" /> : <ShieldCheck />} {pending ? "Saving…" : alreadyVerified ? "Save changes" : "Save & Verify"}
      </Button>
    </div>
  </div>;
}

function Notice({ tone, children }: { tone: "slate" | "amber"; children: ReactNode }) {
  return <p className={cn("flex items-start gap-2 rounded-lg px-3 py-2 text-[12.5px] leading-[18px] [&_svg]:mt-0.5 [&_svg]:shrink-0",
    tone === "amber" ? "bg-amber-50 text-amber-900 ring-1 ring-amber-200/70" : "bg-slate-50 text-ink-2 ring-1 ring-slate-200/70")}>{children}</p>;
}

/** The uploaded original (60 s signed URL) shown inline above the fields so values can be compared side by side. */
function OriginalFile({ file }: { file: DmsFile }) {
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  async function toggle() {
    if (url) { setUrl(""); return; }
    setLoading(true);
    const next = await openStoredFile("student-documents", file.storage_path, false, file.file_name).finally(() => setLoading(false));
    if (next) setUrl(next);
  }
  return <div className="rounded-xl ring-1 ring-slate-200/80 max-sm:rounded-lg max-sm:bg-slate-50 max-sm:ring-0">
    <div className="flex min-w-0 items-center gap-2 px-3 py-2 max-sm:py-1 max-sm:pr-1">
      <FileText className="size-4 shrink-0 text-blue-500" />
      <p className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-ink" title={file.file_name}>
        {file.file_name}{file.version_number > 1 ? <span className="figure ml-1.5 text-[11px] font-normal text-ink-4">v{file.version_number}</span> : null}
      </p>
      <Button size="xs" variant="ghost" onClick={toggle} disabled={loading} className="max-sm:h-9">{loading ? <LoaderCircle className="animate-spin" /> : null}{url ? "Hide original" : "View original"}</Button>
    </div>
    {url && <iframe title={`Original ${file.file_name}`} src={url} className="h-[min(55dvh,24rem)] w-full max-w-full rounded-b-xl sm:h-72 border-t border-slate-100 bg-slate-50" />}
  </div>;
}

/**
 * An identity number input that shows only the masked value until staff choose to reveal it (eye toggle); the full
 * value is editable only while revealed. Blank stays editable (nothing to hide).
 */
export function SensitiveInput({ id, type, value, onChange, invalid, disabled, placeholder, readOnly }: {
  id: string; type: SensitiveIdType; value: string; onChange?: (value: string) => void; invalid?: boolean; disabled?: boolean; placeholder?: string;
  /** View only: the toggle reveals the number but never makes it editable. */ readOnly?: boolean;
}) {
  const [revealed, setRevealed] = useState(false);
  const masked = !revealed && value.trim() !== "";
  return <div className="relative">
    <Input id={id} value={masked ? maskSensitiveId(value, type) : value} readOnly={masked || readOnly} disabled={disabled} autoComplete="off" spellCheck={false}
      placeholder={placeholder} inputMode={type === "aadhaar" ? "numeric" : undefined} maxLength={type === "aadhaar" ? 14 : type === "pan" ? 10 : 20}
      aria-invalid={invalid ? true : undefined} className={cn("figure pr-9", (masked || readOnly) && "cursor-default text-ink-2", readOnly && "bg-slate-50")}
      onChange={e => onChange?.(type === "aadhaar" ? e.target.value : e.target.value.toUpperCase())} />
    {value.trim() !== "" && <button type="button" onClick={() => setRevealed(r => !r)} disabled={disabled}
      aria-label={revealed ? "Hide number" : readOnly ? "Reveal number" : "Reveal number to view or edit"} aria-pressed={revealed} title={revealed ? "Hide" : readOnly ? "Reveal" : "Reveal to view or edit"}
      className="absolute inset-y-0 right-0 grid w-10 place-items-center rounded-r-lg text-ink-3 sm:w-9 transition-colors hover:text-ink">
      {revealed ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
    </button>}
  </div>;
}

/**
 * Safety net for a read that finishes while Realtime is unavailable: while a parent document of this student is still
 * being read (pending, started in the last 3 minutes), re-read the page every 8 s. Renders nothing.
 */
export function ParentOcrPendingWatch() {
  const { data } = useCockpit();
  const router = useRouter();
  const pendingSince = data.parentIdentity.extractions.filter(r => r.is_latest && r.status === "pending").map(r => r.updated_at).sort().at(-1) ?? null;
  const stamp = data.generatedAt;
  useEffect(() => {
    if (!pendingSince) return;
    if (Date.now() - new Date(pendingSince).getTime() > 3 * 60_000) return;
    const timer = setTimeout(() => router.refresh(), 8_000);
    return () => clearTimeout(timer);
  }, [pendingSince, stamp, router]);
  return null;
}
