"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Command } from "cmdk";
import { LogOut, Search, Users } from "lucide-react";
import { signOut } from "@/app/actions/auth";
import { paletteNavItems } from "./nav";
import { createClient } from "@/lib/supabase/client";
import { StatusBadge } from "@/components/ui/status-badge";
import { useShell } from "./shell-context";

const itemClass =
  "flex h-11 sm:h-9 cursor-pointer select-none items-center gap-3 rounded-lg px-2.5 text-[13px] text-ink-2 data-[selected=true]:bg-hover data-[selected=true]:text-ink [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-ink-3";
const groupClass =
  "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.06em] [&_[cmdk-group-heading]]:text-ink-4";

export function CommandPalette() {
  const router = useRouter();
  const { commandOpen, setCommandOpen, isOwner } = useShell();
  const [query, setQuery] = useState("");
  const [, startTransition] = useTransition();

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((o) => !o);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [setCommandOpen]);

  const [matches, setMatches] = useState<{id:string; full_name:string; student_code:string; status:string}[]>([]);
  const [searchFailed, setSearchFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const term = query.trim();
    const timer = setTimeout(async () => {
      if (!term || !commandOpen) return;
      const { data, error } = await createClient().rpc("search_students", {p_query:term}).abortSignal(controller.signal);
      if (controller.signal.aborted) return;
      setSearchFailed(Boolean(error));
      setMatches(data ?? []);
    }, 120);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, commandOpen]);
  const go = (href: string) => {
    setCommandOpen(false);
    setQuery("");
    startTransition(() => router.push(href));
  };
  const nav = paletteNavItems(isOwner);


  return (
    <Command.Dialog
      open={commandOpen}
      onOpenChange={(o) => {
        setCommandOpen(o);
        if (!o) setQuery("");
      }}
      label="Command palette"
      overlayClassName="fixed inset-0 z-50 bg-gray-900/20 animate-fade-in"
      contentClassName="fixed left-1/2 top-[max(0.5rem,env(safe-area-inset-top))] z-50 w-[calc(100vw-1rem)] max-w-[560px] -translate-x-1/2 sm:top-[14vh] sm:w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-line bg-surface shadow-card shadow-overlay animate-pop-in"
    >
      <div className="flex items-center gap-2.5 border-b border-line-soft px-3.5">
        <Search className="size-4 shrink-0 text-ink-4" />
        <Command.Input
          autoFocus
          value={query}
          onValueChange={value => { setMatches([]); setQuery(value); }}
          placeholder="Search pages, tabs, or students…"
          className="h-12 min-w-0 flex-1 bg-transparent text-[14px] text-ink outline-none placeholder:text-ink-4"
        />
        <kbd className="hidden rounded border border-line px-1.5 py-0.5 text-[11px] text-ink-3 sm:inline-block">Esc</kbd>
        <button type="button" onClick={() => setCommandOpen(false)} className="-mr-1.5 h-10 shrink-0 rounded-lg px-2.5 text-[13px] font-medium text-accent hover:bg-accent-tint sm:hidden">
          Cancel
        </button>
      </div>
      <Command.List className="max-h-[min(42dvh,400px)] overflow-y-auto overscroll-contain p-1.5 sm:max-h-[min(60vh,400px)]">
        <Command.Empty className="px-3 py-8 text-center text-[13px] text-ink-3">{searchFailed ? "Student search is unavailable right now. Type again to retry." : "No matches."}</Command.Empty>
        {query.trim() ? (
          <Command.Group heading="Students" className={groupClass}>
            {matches.map(s => <Command.Item key={s.id} className={itemClass} value={s.id + " " + query}
              onSelect={() => go("/students/" + s.id)}><Users/><span className="truncate">{s.full_name}</span>
              <span className="figure text-ink-3">{s.student_code}</span>{s.status === "refunded" && <StatusBadge status="refunded"/>}</Command.Item>)}
            <Command.Item value={`search students ${query}`} onSelect={() => go(`/students?q=${encodeURIComponent(query.trim())}`)} className={itemClass}>
              <Users />
              <span className="min-w-0 flex-1 truncate">
                Search students for <span className="font-medium text-ink">“{query.trim()}”</span>
              </span>
            </Command.Item>
          </Command.Group>
        ) : null}
        <Command.Group heading="Go to" className={groupClass}>
          {nav.map((item) => {
            const Icon = item.icon;
            return (
              <Command.Item key={item.href} value={`${item.label} ${item.keywords?.join(" ") ?? ""}`} onSelect={() => go(item.href)} className={itemClass}>
                <Icon />
                <span className="flex-1">{item.label}</span>
              </Command.Item>
            );
          })}
        </Command.Group>
        <Command.Group heading="Actions" className={groupClass}>
          <Command.Item
            value="sign out logout"
            onSelect={() => {
              setCommandOpen(false);
              startTransition(() => signOut());
            }}
            className={itemClass}
          >
            <LogOut />
            <span className="flex-1">Sign out</span>
          </Command.Item>
        </Command.Group>
      </Command.List>
    </Command.Dialog>
  );
}
