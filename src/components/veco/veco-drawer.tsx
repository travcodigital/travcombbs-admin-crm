"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { usePathname } from "next/navigation";
import { ArrowRight, ArrowUp, Check, Copy, Loader2, Square, SquarePen, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useShell } from "@/components/shell/shell-context";
import { VecoMarkdown } from "./markdown";
import { VecoOrb } from "./veco-orb";

type Message = { id: number; role: "user" | "model"; text: string; toolsUsed?: string[]; error?: boolean; fresh?: boolean };

const STUDENT_PATH = /^\/students\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/i;
const STUDENT_STARTERS = ["What is the flight time?", "When does the visa expire?", "How many documents are still pending?", "What payments are remaining?"];
const GLOBAL_STARTERS = ["Which students have visas expiring soon?", "Show upcoming flights", "Summary of pending documents", "Outstanding payments by university"];
const TOOL_LABEL: Record<string, string> = {
  search_students: "Student search", get_student_overview: "Profile", get_student_travel_and_visa: "Travel & visa",
  get_student_documents_and_steps: "Stages & documents", get_student_payments: "Payments", get_crm_analytics: "CRM reports",
};

const subscribeNoop = () => () => {};
/** "⌘J" on Apple platforms, "Ctrl J" elsewhere (server renders "Ctrl J"). */
export function useVecoShortcut() {
  return useSyncExternalStore(subscribeNoop, () => (/Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent) ? "⌘J" : "Ctrl J"), () => "Ctrl J");
}

/** false on the server and during hydration, true afterwards (re-renders once, no setState-in-effect). */
function useHydrated() {
  return useSyncExternalStore(subscribeNoop, () => true, () => false);
}

let nextId = 1;

/** Chunked word-by-word reveal (≈≤900ms for any length); reduced-motion users get the full text at once. */
function RevealMarkdown({ text, onTick }: { text: string; onTick: () => void }) {
  const words = text.split(/(\s+)/);
  const [n, setN] = useState(() => (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches ? words.length : 0));
  const tick = useRef(onTick);
  useEffect(() => { tick.current = onTick; });
  useEffect(() => {
    if (n >= words.length) return;
    const total = words.length;
    const start = performance.now();
    let raf = requestAnimationFrame(function frame(now) {
      const next = Math.min(total, Math.ceil(total * Math.min(1, (now - start) / Math.min(900, 250 + total * 6))));
      setN(next);
      tick.current();
      if (next < total) raf = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <VecoMarkdown text={n >= words.length ? text : words.slice(0, n).join("")} />;
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" aria-label="Copy answer" title="Copy"
      onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1400); }).catch(() => {}); }}
      className="grid size-9 place-items-center rounded-md text-slate-400 opacity-0 sm:size-6 transition-all hover:bg-slate-100 hover:text-slate-700 focus-visible:opacity-100 group-hover/msg:opacity-100 touch:opacity-100">
      {done ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />}
    </button>
  );
}

/** Global Veco slide-over: ⌘J / Ctrl+J or the sidebar button. Read-only answers from /api/veco/chat. */
export function VecoDrawer() {
  const { vecoOpen, setVecoOpen, headerContent } = useShell();
  const pathname = usePathname();
  const shortcut = useVecoShortcut();
  const hydrated = useHydrated();
  const activeStudentId = STUDENT_PATH.exec(pathname)?.[1] ?? null;
  // headerContent is client-only (set by the page after it mounts), so the server always renders "This student".
  // Use the student's name only after hydration, so the first client render matches the server HTML.
  const student = hydrated && activeStudentId && headerContent?.student?.id === activeStudentId ? headerContent.student : null;

  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "j") {
        e.preventDefault();
        setVecoOpen((o) => !o);
      } else if (e.key === "Escape" && panelRef.current?.contains(document.activeElement)) {
        setVecoOpen(false);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [setVecoOpen]);

  useEffect(() => {
    if (!vecoOpen) return;
    const t = setTimeout(() => inputRef.current?.focus(), 180);
    return () => clearTimeout(t);
  }, [vecoOpen]);

  const toBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);
  useEffect(() => { toBottom(true); }, [messages, pending, toBottom]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const send = useCallback(async (raw: string) => {
    const text = raw.trim();
    if (!text || pending) return;
    const userMsg: Message = { id: nextId++, role: "user", text };
    const history = [...messages.filter((m) => !m.error), userMsg].map(({ role, text: t }) => ({ role, text: t }));
    setMessages((m) => [...m, userMsg]);
    setInput("");
    setPending(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch("/api/veco/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: history, activeStudentId }),
        signal: controller.signal,
      });
      const data = (await res.json().catch(() => null)) as { reply?: string; toolsUsed?: string[]; error?: string } | null;
      if (controller.signal.aborted) return;
      if (!res.ok || !data?.reply) {
        // The proxy redirects signed-out requests to /login before the route's own 401.
        const error = res.status === 401 || res.redirected ?"Your session has expired. Sign in again to use Veco." : data?.error ?? "Veco could not answer right now. Try again.";
        setMessages((m) => [...m, { id: nextId++, role: "model", text: error, error: true }]);
      } else {
        setMessages((m) => [...m, { id: nextId++, role: "model", text: data.reply!, toolsUsed: [...new Set(data.toolsUsed ?? [])], fresh: true }]);
      }
    } catch {
      if (!controller.signal.aborted) setMessages((m) => [...m, { id: nextId++, role: "model", text: "Network error — Veco could not be reached.", error: true }]);
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setPending(false);
      }
    }
  }, [messages, pending, activeStudentId]);

  const clear = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setPending(false);
    setMessages([]);
    setInput("");
    inputRef.current?.focus();
  };

  const stop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setPending(false);
  };

  const onSubmit = (e: FormEvent) => { e.preventDefault(); void send(input); };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(input); }
  };

  const starters = activeStudentId ? STUDENT_STARTERS : GLOBAL_STARTERS;

  const iconBtn = "grid size-10 sm:size-8 place-items-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700";
  return (
    <>
      <div aria-hidden onClick={() => setVecoOpen(false)}
        className={cn("fixed inset-0 z-30 bg-slate-900/10 transition-opacity duration-200", vecoOpen ? "opacity-100" : "pointer-events-none opacity-0")} />
      <aside
        ref={panelRef}
        role="dialog"
        aria-label="Veco assistant"
        aria-hidden={!vecoOpen}
        inert={!vecoOpen}
        className={cn(
          "fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-slate-200/90 bg-white text-slate-900 shadow-[-8px_0_32px_rgba(15,23,42,0.06)] sm:w-[420px]",
          "transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]",
          vecoOpen ? "translate-x-0" : "pointer-events-none translate-x-full max-lg:shadow-none",
        )}
      >
        <header className="flex h-13 shrink-0 items-center justify-between border-b border-slate-100 px-4 sm:px-5 max-sm:box-content max-sm:pt-[env(safe-area-inset-top)]">
          <div className="flex items-center gap-2.5">
            <VecoOrb size="sm" state={pending ? "thinking" : "idle"} />
            <h2 className="text-[14px] font-semibold text-slate-900 max-sm:text-[16px]">Veco</h2>
            <span className="text-[12px] text-slate-400 max-sm:text-[12.5px] max-sm:text-slate-500">Read-only</span>
          </div>
          <div className="flex items-center gap-1">
            <button type="button" onClick={clear} disabled={!messages.length && !input} title="New chat" aria-label="New chat"
              className={cn(iconBtn, "disabled:pointer-events-none disabled:opacity-40")}>
              <SquarePen className="size-4" />
            </button>
            <button type="button" onClick={() => setVecoOpen(false)} aria-label="Close Veco" title={`Close (Esc · ${shortcut})`} className={iconBtn}>
              <X className="size-4" />
            </button>
          </div>
        </header>

        {activeStudentId ? (
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/80 px-4 py-2 sm:px-5 text-[12px] text-slate-600 max-sm:text-[13px]">
            <span className="min-w-0 truncate">
              Student: <span className="font-medium text-slate-900">{student ? student.name : "This student"}</span>
              {student ? <span className="tabular-nums text-slate-500"> · {student.code}</span> : null}
            </span>
          </div>
        ) : null}

        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:thin]" aria-live="polite">
          {!messages.length ? (
            <div className="px-4 pt-6 sm:px-6 sm:pt-10">
              <h3 className="text-[18px] font-semibold tracking-tight text-slate-900">What do you want to check?</h3>
              <p className="mt-1 text-[13px] text-slate-500 max-sm:text-[13.5px]">Instant read-only answers from live student records.</p>
              <ul className="mt-6 divide-y divide-slate-100 border-y border-slate-100">
                {starters.map((text) => (
                  <li key={text}>
                    <button type="button" onClick={() => void send(text)}
                      className="group -mx-2 flex w-[calc(100%+1rem)] items-center justify-between rounded-lg px-2 py-3 text-left text-[13px] max-sm:min-h-12 max-sm:text-[14.5px] text-slate-700 transition-colors hover:bg-slate-50/70 hover:text-slate-950">
                      <span>{text}</span>
                      <ArrowRight className="size-3.5 shrink-0 text-slate-400 opacity-0 transition-opacity group-hover:opacity-100 touch:opacity-100" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <ul className="space-y-5 px-4 py-5 sm:px-5">
              {messages.map((m) => (
                <li key={m.id} className={cn("veco-rise flex", m.role === "user" ? "justify-end" : "justify-start")}>
                  {m.role === "user" ? (
                    <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-slate-100 px-3.5 py-2 text-[13.5px] leading-relaxed text-slate-900 max-sm:text-[15px]">{m.text}</div>
                  ) : (
                    <div className="group/msg w-full min-w-0">
                      <div className={cn("text-[13.5px] leading-relaxed max-sm:text-[15px]", m.error ? "text-rose-700" : "text-slate-800")}>
                        {m.error ? m.text : m.fresh ? <RevealMarkdown text={m.text} onTick={toBottom} /> : <VecoMarkdown text={m.text} />}
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        {m.toolsUsed?.length ? (
                          <p className="min-w-0 truncate text-[11.5px] text-slate-400">Checked: {m.toolsUsed.map((t) => TOOL_LABEL[t] ?? t).join(" · ")}</p>
                        ) : null}
                        {!m.error ? <CopyButton text={m.text} /> : null}
                      </div>
                    </div>
                  )}
                </li>
              ))}
              {pending ? (
                <li role="status" className="flex items-center gap-2 text-[12.5px] text-slate-500">
                  <Loader2 className="size-3.5 animate-spin" aria-hidden /> Checking live CRM records…
                </li>
              ) : null}
            </ul>
          )}
        </div>

        <form onSubmit={onSubmit} className="shrink-0 border-t border-slate-100 bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:p-4">
          <div className="flex items-end gap-2 rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2 transition-colors focus-within:border-slate-400 focus-within:bg-white">
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              rows={1}
              maxLength={4000}
              placeholder={student ? `Ask about ${student.name}…` : "Ask Veco…"}
              aria-label="Message Veco"
              className="max-h-32 min-h-6 flex-1 resize-none bg-transparent py-0.5 text-[13.5px] leading-5 text-slate-900 outline-none [field-sizing:content] placeholder:text-slate-400"
            />
            {pending ? (
              <button type="button" onClick={stop} aria-label="Stop" title="Stop"
                className="grid size-9 shrink-0 place-items-center rounded-lg bg-slate-900 text-white sm:size-7 hover:bg-slate-800">
                <Square className="size-3 fill-current" />
              </button>
            ) : (
              <button type="submit" disabled={!input.trim()} aria-label="Send"
                className="grid size-9 shrink-0 place-items-center rounded-lg bg-slate-900 text-white sm:size-7 transition-colors hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-400">
                <ArrowUp className="size-4" strokeWidth={2.2} />
              </button>
            )}
          </div>
          <p className="mt-2 text-[11px] text-slate-400 max-sm:hidden">Enter to send · {shortcut}</p>
        </form>
      </aside>
    </>
  );
}
