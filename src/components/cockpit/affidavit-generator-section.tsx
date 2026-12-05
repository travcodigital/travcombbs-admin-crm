"use client";

import { useState } from "react";
import { CircleAlert, Download, Eye, FileSignature, FileText, RotateCcw, Sparkles } from "lucide-react";
import { AFFIDAVIT_TEMPLATES, type AffidavitHistoryEntry } from "@/lib/affidavits/registry";
import { Button, buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { cn, formatDateTime } from "@/lib/utils";
import { useCockpit } from "./context";
import { BentoCard, BentoHeader } from "./primitives";
import { AffidavitGeneratorModal, PdfDownloadButton, templateLabel, type AffidavitModalIntent } from "./affidavit-generator-modal";
import { PersonDetails } from "./person-details";

/**
 * Student Profile → Settings: the six affidavit types (headings only), ONE "Generate Affidavit" entry point, the
 * Saved Person Details (044: what every affidavit pre-fills from) and this student's generated versions.
 */
export function AffidavitGeneratorSection() {
  const { data, staffName } = useCockpit();
  const { available, history } = data.affidavits;
  const [intent, setIntent] = useState<AffidavitModalIntent | null>(null);
  const [openCount, setOpenCount] = useState(0);
  const open = (next: AffidavitModalIntent) => { setIntent(next); setOpenCount((n) => n + 1); };

  return (
    <BentoCard className="overflow-hidden">
      <BentoHeader icon={<FileSignature />} tone="bg-indigo-100 text-indigo-600" title="Affidavit Generator"
        description="Notary-ready affidavits from this student’s profile · DOCX, plus PDF when the server can convert"
        action={<Button size="sm" onClick={() => open({ kind: "pick" })}><Sparkles /> Generate Affidavit</Button>} />

      <div className="px-5 py-4">
        <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-4">Affidavits</h3>
        <ul className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-3">
          {AFFIDAVIT_TEMPLATES.map((t) => (
            <li key={t.slug} className="flex h-9 items-center gap-2.5 rounded-lg bg-slate-50/70 px-3 ring-1 ring-slate-200/60">
              <FileText className="size-3.5 shrink-0 text-ink-4" aria-hidden />
              <span className="truncate text-[13px] font-medium text-ink">{t.label}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="border-t border-slate-100 px-5 py-4">
        <div className="mb-2 flex items-baseline gap-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-4">Saved Person Details</h3>
          <span className="text-[11.5px] text-ink-4">Saved once · pre-fills every affidavit · never changes the CRM profile</span>
        </div>
        <PersonDetails />
      </div>

      <div className="border-t border-slate-100 px-5 pb-4 pt-3.5">
        <div className="mb-2 flex items-center gap-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-4">Generated Affidavits</h3>
          {history.length ? <span className="tabular rounded-full bg-slate-100 px-1.5 text-[11px] font-semibold text-ink-3">{history.length}</span> : null}
        </div>
        {!available ? (
          <p className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-[12.5px] text-amber-800">
            <CircleAlert className="size-4 shrink-0" /> History is unavailable until database migration 042 is applied.
          </p>
        ) : history.length === 0 ? (
          <div className="rounded-xl ring-1 ring-slate-200/70">
            <EmptyState compact icon={<FileSignature />} title="No affidavits generated yet"
              description="Generated versions appear here with their DOCX / PDF downloads. Regenerating creates a new version; earlier ones are kept." />
          </div>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200/70">
            {history.map((entry) => (
              <HistoryRow key={entry.id} entry={entry} by={staffName(entry.generated_by) ?? "—"}
                onPreview={() => open({ kind: "preview", entry })}
                onRegenerate={() => open({ kind: "regenerate", slug: entry.template_slug, values: entry.input_snapshot ?? {} })} />
            ))}
          </ul>
        )}
      </div>

      {intent ? <AffidavitGeneratorModal key={openCount} intent={intent} onClose={() => setIntent(null)} /> : null}
    </BentoCard>
  );
}

function HistoryRow({ entry, by, onPreview, onRegenerate }: { entry: AffidavitHistoryEntry; by: string; onPreview: () => void; onRegenerate: () => void }) {
  const ready = entry.pdf_status === "ready";
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3.5 py-2.5 transition-colors hover:bg-slate-50/60">
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-[13px] font-semibold text-ink">{templateLabel(entry.template_slug, entry.affidavit_name)}</span>
          <span className="tabular rounded-full bg-indigo-50 px-1.5 py-px text-[11px] font-semibold text-indigo-700">v{entry.version}</span>
          <span className="rounded bg-slate-100 px-1 py-px text-[10.5px] font-semibold tracking-[0.04em] text-ink-2">DOCX</span>
          <span title={ready ? "PDF available" : entry.pdf_status === "failed" ? "PDF conversion failed" : "PDF not produced (converter not configured)"}
            className={cn("rounded px-1 py-px text-[10.5px] font-semibold tracking-[0.04em]", ready ? "bg-slate-100 text-ink-2" : "bg-slate-50 text-ink-4 line-through")}>PDF</span>
        </div>
        <p className="mt-0.5 text-[12px] text-ink-3">
          <time dateTime={entry.created_at} className="tabular">{formatDateTime(entry.created_at)} IST</time> · {by}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="xs" variant="ghost" onClick={onPreview}><Eye /> Preview</Button>
        <a href={entry.endpoints.docx.download} className={buttonClasses("secondary", "xs")}><Download /> DOCX</a>
        <PdfDownloadButton entry={entry} size="xs" />
        <Button size="xs" variant="ghost" onClick={onRegenerate} title="Pre-fill from this version and generate the next one (this version is kept)"><RotateCcw /> Regenerate</Button>
      </div>
    </li>
  );
}
