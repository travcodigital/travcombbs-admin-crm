"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import { useRevealActiveTab } from "@/hooks/use-reveal-active-tab";
import { Download, Eye, FileText, FolderOpen, Receipt, Search, Stamp } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { Modal } from "@/components/ui/modal";
import { bento } from "@/components/cockpit/primitives";
import { useCockpit } from "@/components/cockpit/context";
import { PAYMENT_FILE_ROLES, paymentReceiptItem, stageLabel } from "@/lib/dms";
import { cn, formatDateTime } from "@/lib/utils";
import { dmsFileDownloadName, paymentFileDownloadName } from "@/lib/dms-download-name";
import { openStoredFile, type StoredBucket } from "./file-actions";

type Kind = "document" | "payment" | "apostille";
type RepoFile = {
  key: string;
  title: string;
  fileName: string;
  detail: string | null;
  stage: number;
  uploadedAt: string;
  uploadedBy: string | null;
  version: number | null;
  kind: Kind;
  bucket: StoredBucket;
  path: string;
  /** Standardized download filename (lib/download-filename); storage keeps the original name. */
  downloadName: string;
};

const fileNameFromPath = (path: string) => path.split("/").pop()?.replace(/^\d+-/, "") ?? path;

/** Current files for the student, from the same rows Stages, Payments and Travel & Visa write (no copies). */
function useRepositoryFiles(): RepoFile[] {
  const { data } = useCockpit();
  return useMemo(() => {
    const items = new Map(data.dmsItems.map((i) => [i.id, i]));
    const payments = new Map(data.payments.map((p) => [p.id, p]));
    const rows: RepoFile[] = [];
    const source = { studentName: data.student.full_name, ...data };
    for (const f of data.dmsFiles) {
      const item = items.get(f.dms_item_id);
      if (!item || !f.is_current) continue;
      const payment = f.payment_id ? payments.get(f.payment_id) : undefined;
      const role = f.payment_file_role ? PAYMENT_FILE_ROLES[f.payment_file_role] : null;
      rows.push({
        key: f.id,
        title: item.title,
        fileName: f.file_name,
        detail: f.file_kind === "apostille" ? "Apostilled copy" : [role, payment?.payment_ref].filter(Boolean).join(" · ") || null,
        stage: f.file_kind === "apostille" ? 4 : item.stage_number,
        uploadedAt: f.uploaded_at,
        uploadedBy: f.uploaded_by,
        version: f.version_number,
        kind: f.file_kind === "apostille" ? "apostille" : f.payment_id ? "payment" : "document",
        bucket: "student-documents",
        path: f.storage_path,
        downloadName: dmsFileDownloadName(source, f),
      });
    }
    // Receipts logged in Finance before the DMS existed live in the payment-receipts bucket.
    for (const p of data.payments) {
      if (!p.legacy_receipt_path) continue;
      const category = data.paymentCategories.find((c) => c.key === p.category);
      const item = paymentReceiptItem(data.dmsItems, p.category);
      rows.push({
        key: `legacy-${p.id}`,
        title: category?.receipt_title ?? "Payment receipt",
        fileName: fileNameFromPath(p.legacy_receipt_path),
        detail: `Finance receipt · ${p.payment_ref}`,
        stage: item?.stage_number ?? category?.receipt_stage ?? 1,
        uploadedAt: p.logged_at,
        uploadedBy: p.logged_by,
        version: null,
        kind: "payment",
        bucket: "payment-receipts",
        path: p.legacy_receipt_path,
        downloadName: paymentFileDownloadName(source, p, "receipt", { fileName: fileNameFromPath(p.legacy_receipt_path), storagePath: p.legacy_receipt_path }),
      });
    }
    return rows.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
  }, [data]);
}

const KIND_TILE: Record<Kind, { tone: string; icon: ReactNode }> = {
  document: { tone: "bg-blue-50 text-blue-600", icon: <FileText /> },
  payment: { tone: "bg-emerald-50 text-emerald-600", icon: <Receipt /> },
  apostille: { tone: "bg-violet-50 text-violet-600", icon: <Stamp /> },
};
const pillBtn = "inline-flex h-10 items-center sm:h-8 gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition-colors duration-150 [&_svg]:size-3.5";

function FileTile({ file, onPreview }: { file: RepoFile; onPreview: (file: RepoFile, url: string) => void }) {
  const { staffName } = useCockpit();
  const tile = KIND_TILE[file.kind];
  const preview = async () => { const url = await openStoredFile(file.bucket, file.path, false); if (url) onPreview(file, url); };
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-xl p-3 ring-1 sm:p-4 ring-slate-900/[0.05] transition-shadow duration-150 hover:shadow-[0_6px_20px_rgba(15,23,42,0.06)] max-sm:rounded-none max-sm:p-0 max-sm:ring-0 max-sm:hover:shadow-none">
      {/* Phones: tap the row to preview; download is the one trailing action. */}
      <div className="flex min-w-0 items-center sm:hidden">
        <button type="button" onClick={preview} aria-label={`Preview ${file.title}`} className="flex min-h-[60px] min-w-0 flex-1 items-center gap-3 py-2.5 pl-4 text-left active:bg-slate-50">
          <span className={cn("grid size-9 shrink-0 place-items-center rounded-lg [&_svg]:size-[18px]", tile.tone)}>{tile.icon}</span>
          <span className="min-w-0 flex-1">
            <span className="block break-words text-[14.5px] font-medium leading-5 text-ink">{file.title}{file.version && file.version > 1 ? <span className="figure text-[12px] font-normal text-ink-3"> v{file.version}</span> : null}</span>
            <span className="tabular block truncate text-[12.5px] leading-[18px] text-ink-3">{file.detail ? `${file.detail} · ` : ""}{formatDateTime(file.uploadedAt)} · {staffName(file.uploadedBy) ?? "Staff"}</span>
          </span>
        </button>
        <button type="button" onClick={() => openStoredFile(file.bucket, file.path, true, file.downloadName)} aria-label={`Download ${file.fileName}`}
          className="mr-1.5 grid size-11 shrink-0 place-items-center rounded-lg text-ink-3 active:bg-slate-100"><Download className="size-[18px]" /></button>
      </div>
      <div className="flex min-w-0 items-start gap-3 max-sm:hidden">
        <span className={cn("grid size-10 shrink-0 place-items-center rounded-xl [&_svg]:size-5", tile.tone)}>{tile.icon}</span>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-[13.5px] font-semibold text-ink">
            <span className="truncate" title={file.title}>{file.title}</span>
            {file.version && file.version > 1 ? <span className="figure shrink-0 rounded-md bg-slate-100 px-1.5 text-[10.5px] font-semibold leading-[18px] text-ink-3">v{file.version}</span> : null}
          </p>
          <p className="truncate text-[12px] text-ink-3" title={file.fileName}>{file.fileName}{file.detail ? ` · ${file.detail}` : ""}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 max-sm:hidden">
        <p className="min-w-0 text-[12px] text-ink-3">
          <span className="tabular text-ink-2">{formatDateTime(file.uploadedAt)}</span> IST · {staffName(file.uploadedBy) ?? "Staff"}
        </p>
        <div className="flex gap-1.5 max-[399px]:w-full max-[399px]:[&>*]:flex-1 max-[399px]:[&>*]:justify-center">
          <button type="button" onClick={preview} aria-label={`Preview ${file.fileName}`} className={cn(pillBtn, "bg-blue-50 text-blue-700 hover:bg-blue-100")}><Eye /> Preview</button>
          <button type="button" onClick={() => openStoredFile(file.bucket, file.path, true, file.downloadName)} aria-label={`Download ${file.fileName}`}
            className={cn(pillBtn, "bg-slate-50 text-ink-2 ring-1 ring-slate-900/[0.05] hover:bg-slate-100 hover:text-ink")}><Download /> Download</button>
        </div>
      </div>
    </li>
  );
}

/**
 * Documents tab: read-only repository of every current file, one stage at a time. Uploads happen
 * where the work happens (Stages, Payments, Travel & Visa); each file is stored once.
 */
export function DocumentRepository() {
  const { data } = useCockpit();
  const all = useRepositoryFiles();
  const stages = data.admissionStages;
  const [stage, setStage] = useState(() => stages.find((s) => s.status === "in_progress")?.stage_number ?? 1);
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState<{ file: RepoFile; url: string } | null>(null);

  const q = query.trim().toLowerCase();
  const matching = q ? all.filter((f) => `${f.title} ${f.fileName} ${f.detail ?? ""}`.toLowerCase().includes(q)) : all;
  const files = matching.filter((f) => f.stage === stage);
  const current = stages.find((s) => s.stage_number === stage);
  const strip = useRef<HTMLElement>(null);
  useRevealActiveTab(strip, stage);

  return (
    <div className="space-y-3 sm:space-y-5">
      {/* Segmented stage strip: one line per pill; columns never shrink below their content (scrolls on mobile). */}
      <nav ref={strip} aria-label="Document stages" className="overflow-x-auto overscroll-x-contain rounded-2xl [scrollbar-width:none] [&::-webkit-scrollbar]:hidden bg-white p-1.5 shadow-[0_4px_24px_rgba(15,23,42,0.05)] ring-1 ring-slate-900/[0.04] max-sm:-mx-4 max-sm:rounded-none max-sm:bg-transparent max-sm:px-4 max-sm:py-0 max-sm:shadow-none max-sm:ring-0">
        <div className="grid grid-cols-[repeat(6,minmax(max-content,1fr))] gap-1.5">
          {stages.map((s) => {
            const active = s.stage_number === stage;
            const n = matching.filter((f) => f.stage === s.stage_number).length;
            return (
              <button key={s.stage_number} type="button" aria-current={active ? "page" : undefined} onClick={() => setStage(s.stage_number)} title={s.full_name}
                className={cn("flex items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-2 py-2.5 text-[12.5px] font-medium transition-all duration-150 max-sm:h-9 max-sm:rounded-full max-sm:px-3 max-sm:py-0 max-sm:text-[13px]",
                  active ? "bg-blue-600 text-white shadow-sm max-sm:shadow-none" : "text-slate-600 max-sm:bg-white max-sm:ring-1 max-sm:ring-slate-900/[0.07] hover:bg-slate-100/80 hover:text-slate-900")}>
                <span className={cn("figure text-[11px] font-semibold max-sm:hidden", active ? "text-white/70" : "text-slate-400")}>{stageLabel(s.stage_number)}</span>
                <span>{s.short_name}</span>
                <span className={cn("tabular min-w-5 rounded-full px-1.5 py-0.5 text-center text-[11px] font-semibold leading-none",
                  active ? "bg-white/20 text-white" : q && n ? "bg-blue-50 text-blue-600" : "bg-slate-100 text-slate-600")}>{n}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <section className={cn(bento, "@container overflow-hidden")} aria-label={current?.full_name}>
        <header className="flex flex-wrap items-center gap-3 px-4 pt-4 sm:px-5 sm:pt-5 max-sm:gap-2.5 max-sm:border-b max-sm:border-slate-100 max-sm:py-3.5">
          <span className="max-sm:hidden figure grid size-10 shrink-0 place-items-center rounded-xl bg-blue-50 text-[13px] font-semibold text-blue-600">{stageLabel(stage)}</span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-semibold text-ink">{current?.full_name ?? `Stage ${stageLabel(stage)}`}</h2>
            <p className="text-[12.5px] text-ink-3">{files.length} {files.length === 1 ? "document" : "documents"}{q ? ` matching “${query.trim()}”` : ""} · times in IST</p>
          </div>
          <label className="relative w-full sm:w-64">
            <span className="sr-only">Search documents</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-slate-400" />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search documents"
              className="w-full rounded-xl border border-slate-200/70 bg-slate-50 py-2.5 pl-8 pr-3 text-sm sm:py-2 text-ink outline-none transition-colors duration-150 placeholder:text-ink-4 focus:border-blue-500 focus:bg-white" />
          </label>
        </header>
        {files.length ? (
          <ul className="grid grid-cols-1 gap-3 p-3 sm:p-5 @[52rem]:grid-cols-2 max-sm:gap-0 max-sm:divide-y max-sm:divide-slate-100 max-sm:p-0">
            {files.map((f) => <FileTile key={f.key} file={f} onPreview={(file, url) => setPreview({ file, url })} />)}
          </ul>
        ) : (
          <div className="p-4 sm:p-5">
            <EmptyState compact icon={<FolderOpen />} title={q ? "No documents match your search" : "No documents uploaded yet"}
              description={q ? "Try another name, or check the other stages." : "Files uploaded in Stages, Payments and Travel & Visa for this stage appear here automatically."} />
          </div>
        )}
      </section>

      <Modal open={preview !== null} onClose={() => setPreview(null)} title={preview?.file.title ?? ""} description={preview?.file.fileName} size="xl">
        {preview ? <iframe className="h-[65vh] w-full" title={preview.file.fileName} src={preview.url} /> : null}
      </Modal>
    </div>
  );
}
