"use client";

import { useRouter } from "next/navigation";
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, startTransition, type ReactNode } from "react";
import { AlertCircle, CheckCircle2, FileText, Loader2, RotateCcw, X } from "lucide-react";
import type { DmsFile, Item } from "@/lib/dms";
import { dmsPath, prepareFile, putObject, registerObject, UploadError } from "@/lib/dms-upload";
import { hasCrmListener } from "@/lib/crm-sync-bus";
import { formatBytes } from "@/lib/uploads";
import { cn } from "@/lib/utils";

/**
 * Per-file upload state for the student cockpit. Lives above the tabs and the step drawer, so closing the
 * drawer or switching tabs never orphans an upload. Each file moves
 *   uploading (real %) → registering → done   |   error (readable message + one-click Retry)
 * and the loading state always ends: every path settles the task. A finished file is shown immediately from the
 * row the server returned; the page refreshes in the background (never awaited by the UI).
 */
export type UploadStatus = "uploading" | "registering" | "done" | "error";
export type UploadTask = {
  key: string; itemId: string; name: string; size: number; status: UploadStatus; progress: number;
  error: string | null; retryable: boolean; previous: string | null;
};
type Internal = UploadTask & { file: File | null; item: Item; path: string | null; uploaded: boolean };

type Ctx = {
  tasks: UploadTask[];
  start: (item: Item, files: File[], previous?: string | null) => void;
  retry: (key: string) => void;
  dismiss: (key: string) => void;
  /** Files registered in this session that the server data does not include yet. */
  recent: DmsFile[];
  /** previous file id → replacing file id, for versions replaced in this session. */
  replaced: ReadonlyMap<string, string>;
};
const UploadContext = createContext<Ctx | null>(null);

export function useUploads() {
  const ctx = use(UploadContext);
  if (!ctx) throw new Error("useUploads outside UploadProvider");
  return ctx;
}

/** Server files plus files registered moments ago; a version replaced in this session stops being current at once. */
export function mergeFiles(server: DmsFile[], recent: DmsFile[], replaced: ReadonlyMap<string, string>) {
  const known = new Set(server.map(file => file.id));
  const added = recent.filter(file => !known.has(file.id));
  if (!added.length) return server;
  return [...added, ...server.map(file => {
    const next = replaced.get(file.id);
    return next && !known.has(next) ? { ...file, is_current: false, replaced_by_file_id: next } : file;
  })];
}

export function UploadProvider({ serverFiles, children }: { serverFiles: DmsFile[]; children: ReactNode }) {
  const router = useRouter();
  const [tasks, setTasks] = useState<Internal[]>([]);
  const [recent, setRecent] = useState<DmsFile[]>([]);
  const [replaced, setReplaced] = useState<ReadonlyMap<string, string>>(new Map());
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const controllers = useRef(new Map<string, AbortController>());

  const patch = useCallback((key: string, changes: Partial<Internal>) =>
    setTasks(all => all.map(task => task.key === key ? { ...task, ...changes } : task)), []);

  // registerObject announces every saved file on the CRM sync bus; a page with useCrmRealtime refreshes (debounced,
  // coalesced). This timer is only the fallback for a host page without it, or a response that named no student.
  const scheduleRefresh = useCallback((announced: boolean) => {
    if (announced && hasCrmListener()) return;
    clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => startTransition(() => router.refresh()), 400);
  }, [router]);

  const run = useCallback(async (task: Internal) => {
    const controller = new AbortController();
    controllers.current.set(task.key, controller);
    let { path, uploaded } = task;
    try {
      if (!task.file) throw new UploadError("Choose the file again to retry.", "validation", false);
      const file = prepareFile(task.file);
      path ??= dmsPath(task.item, file, "original");
      if (!uploaded) {
        patch(task.key, { status: "uploading", progress: 0, error: null, path });
        await putObject(path, file, { signal: controller.signal, onProgress: fraction => patch(task.key, { progress: Math.round(fraction * 100) }) });
        uploaded = true;
      }
      patch(task.key, { status: "registering", progress: 100, uploaded: true, path });
      const saved = await registerObject({ p_item: task.item.id, p_path: path, p_name: file.name, p_mime: file.type, p_size: file.size, p_replace: task.previous }, controller.signal);
      if (saved.file) setRecent(all => [saved.file!, ...all]);
      if (task.previous) setReplaced(all => new Map(all).set(task.previous!, saved.id));
      patch(task.key, { status: "done", error: null, file: null });
      scheduleRefresh(Boolean(saved.file?.student_id));
    } catch (cause) {
      const error = cause instanceof UploadError ? cause : new UploadError("Upload interrupted. Please try again.", "uploading");
      console.error("[dms upload]", task.name, cause);
      patch(task.key, { status: "error", error: error.message, retryable: error.retryable && Boolean(task.file), uploaded, path });
    } finally {
      controllers.current.delete(task.key);
    }
  }, [patch, scheduleRefresh]);

  const start = useCallback((item: Item, files: File[], previous: string | null = null) => {
    const created: Internal[] = files.map((file, index) => ({
      key: `${item.id}:${Date.now()}:${index}:${file.name}`, itemId: item.id, name: file.name, size: file.size,
      status: "uploading", progress: 0, error: null, retryable: true, previous: index === 0 ? previous : null,
      file, item, path: null, uploaded: false,
    }));
    if (!created.length) return;
    setTasks(all => [...all, ...created]);
    // Sequential per selection keeps version numbers in order and the connection uncontended.
    void (async () => { for (const task of created) await run(task); })();
  }, [run]);

  const retry = useCallback((key: string) => {
    const task = tasks.find(candidate => candidate.key === key);
    if (!task || task.status !== "error") return;
    void run({ ...task, status: task.uploaded ? "registering" : "uploading", error: null });
  }, [tasks, run]);

  const dismiss = useCallback((key: string) => {
    controllers.current.get(key)?.abort();
    setTasks(all => all.filter(task => task.key !== key));
  }, []);

  // Finished uploads leave the queue once the refreshed server data lists the file.
  const known = useMemo(() => new Set(serverFiles.map(file => file.id)), [serverFiles]);
  useEffect(() => {
    if (!recent.some(file => known.has(file.id))) return;
    const pending = recent.filter(file => !known.has(file.id));
    const timer = setTimeout(() => {
      setRecent(pending);
      setTasks(all => all.filter(task => task.status !== "done" || pending.some(file => file.dms_item_id === task.itemId)));
    }, 1500);
    return () => clearTimeout(timer);
  }, [known, recent]);

  // Warn before leaving while bytes are still moving.
  const active = tasks.some(task => task.status === "uploading" || task.status === "registering");
  useEffect(() => {
    if (!active) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active]);
  useEffect(() => () => clearTimeout(refreshTimer.current), []);

  const value = useMemo<Ctx>(() => ({
    tasks: tasks.map((task): UploadTask => ({ key: task.key, itemId: task.itemId, name: task.name, size: task.size, status: task.status,
      progress: task.progress, error: task.error, retryable: task.retryable, previous: task.previous })),
    start, retry, dismiss, recent, replaced,
  }), [tasks, start, retry, dismiss, recent, replaced]);
  return <UploadContext value={value}>{children}</UploadContext>;
}

/** Live rows for one item's uploads: progress while sending, a tick when saved, the error and Retry when not. */
export function UploadQueue({ itemId, className }: { itemId: string; className?: string }) {
  const { tasks, retry, dismiss } = useUploads();
  const mine = tasks.filter(task => task.itemId === itemId);
  if (!mine.length) return null;
  return <ul className={cn("space-y-1.5", className)} aria-live="polite">
    {mine.map(task => {
      const busy = task.status === "uploading" || task.status === "registering";
      return <li key={task.key} className={cn("flex flex-wrap items-center gap-2 rounded-xl px-3 py-2 text-[12px] ring-1",
        task.status === "error" ? "bg-rose-50/70 ring-rose-200" : task.status === "done" ? "bg-emerald-50/60 ring-emerald-200/70" : "bg-white ring-slate-900/[0.06]")}>
        {task.status === "error" ? <AlertCircle size={15} className="shrink-0 text-rose-600" />
          : task.status === "done" ? <CheckCircle2 size={15} className="shrink-0 text-emerald-600" />
          : busy ? <Loader2 size={15} className="shrink-0 animate-spin text-blue-600" /> : <FileText size={15} />}
        <div className="min-w-0 flex-1 basis-32">
          <p className="break-all font-medium text-ink">{task.name} <span className="font-normal text-ink-4">· {formatBytes(task.size)}</span></p>
          {task.status === "uploading" && <div className="mt-1 flex items-center gap-2">
            <div role="progressbar" aria-label={`Uploading ${task.name}`} aria-valuenow={task.progress} aria-valuemin={0} aria-valuemax={100} className="h-1 flex-1 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-blue-600 transition-[width] duration-200" style={{ width: `${Math.max(task.progress, 3)}%` }} />
            </div>
            <span className="figure w-9 text-right text-[11px] text-ink-3">{task.progress}%</span>
          </div>}
          {task.status === "registering" && <p className="text-[11.5px] text-ink-3">Saving file record…</p>}
          {task.status === "done" && <p className="text-[11.5px] text-emerald-700">Uploaded</p>}
          {task.status === "error" && <p role="alert" className="text-[11.5px] text-rose-700">{task.error}</p>}
        </div>
        {task.status === "error" && task.retryable && <button type="button" onClick={() => retry(task.key)}
          className="inline-flex h-9 items-center gap-1 rounded-full bg-white px-2.5 text-[12px] font-semibold text-rose-700 sm:h-7 ring-1 ring-rose-200 hover:bg-rose-100 [&_svg]:size-3.5"><RotateCcw /> Retry</button>}
        {(task.status === "error" || task.status === "done" || task.status === "uploading") && <button type="button" aria-label={task.status === "uploading" ? `Cancel ${task.name}` : `Dismiss ${task.name}`} onClick={() => dismiss(task.key)}
          className="grid size-9 place-items-center rounded-full text-ink-3 hover:bg-slate-100 hover:text-ink sm:size-7"><X size={14} /></button>}
      </li>;
    })}
  </ul>;
}
