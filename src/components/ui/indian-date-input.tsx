"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { inputClass } from "@/components/ui/form";
import { cn, dayKey, indianToIso, isoToIndian } from "@/lib/utils";

const noop = () => () => {};
const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]; // Monday-first (weekStartsOn: 1)
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const pad = (n: number) => String(n).padStart(2, "0");
const isoOf = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;

/** Masks typed digits into DD/MM/YYYY (slashes are inserted automatically). */
function mask(raw: string) {
  const digits = raw.replace(/\D/g, "").slice(0, 8);
  return [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4, 8)].filter(Boolean).join("/");
}

type Props = {
  id?: string;
  /** ISO YYYY-MM-DD ("" = empty). Omit for an uncontrolled field (use `defaultValue` + `name`). */
  value?: string;
  defaultValue?: string;
  /** Receives ISO YYYY-MM-DD, or "" while the typed text is empty / incomplete / not a real date. */
  onChange?: (iso: string) => void;
  /** Inclusive ISO bounds; days outside them are disabled in the calendar and flagged when typed. */
  min?: string;
  max?: string;
  /** Submits the ISO value under this name in uncontrolled <form>s. */
  name?: string;
  required?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  className?: string;
  /** Overrides for the text field itself (e.g. a compact pill height). */
  inputClassName?: string;
  "aria-label"?: string;
};

/**
 * Indian date field: DD/MM/YYYY masked text + a Monday-first calendar popover. The UI is DD/MM/YYYY only;
 * form state, server actions and the database always receive ISO YYYY-MM-DD.
 */
export function IndianDateInput({ id, value, defaultValue, onChange, min, max, name, required, disabled, invalid, className, inputClassName, ...aria }: Props) {
  const controlled = value !== undefined;
  const [inner, setInner] = useState(defaultValue ?? "");
  const iso = controlled ? value : inner;
  // `synced` = the ISO value the text was last derived from or emitted; an outside change re-derives the text.
  const [state, setState] = useState({ text: isoToIndian(iso) ?? "", synced: iso });
  if (state.synced !== iso) setState({ text: isoToIndian(iso) ?? "", synced: iso });
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  const emit = (next: string, text: string) => {
    setState({ text, synced: next });
    if (!controlled) setInner(next);
    onChange?.(next);
  };
  const type = (raw: string) => {
    const text = mask(raw);
    emit(indianToIso(text) ?? "", text);
  };
  const pick = (day: string) => {
    emit(day, isoToIndian(day) ?? "");
    setOpen(false);
  };

  const parsed = indianToIso(state.text);
  const incomplete = state.text.length > 0 && !parsed;
  const outOfRange = Boolean(parsed && ((min && parsed < min) || (max && parsed > max)));
  const flagged = invalid || outOfRange || (incomplete && state.text.length === 10);

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" && e.altKey) { e.preventDefault(); setOpen(true); }
  };

  return (
    <div ref={wrap} className={cn("relative min-w-0", className)}>
      <input id={id} type="text" inputMode="numeric" autoComplete="off" placeholder="DD/MM/YYYY" maxLength={10}
        value={state.text} disabled={disabled} required={required} aria-invalid={flagged || undefined}
        title={outOfRange ? "Date is outside the allowed range" : undefined}
        onChange={(e) => type(e.target.value)} onKeyDown={onKey}
        className={cn(inputClass, "figure pr-9 tabular-nums", inputClassName)} {...aria} />
      <button type="button" disabled={disabled} onClick={() => setOpen((o) => !o)} aria-label="Open calendar" aria-expanded={open}
        className="absolute right-0.5 top-1/2 grid size-8 -translate-y-1/2 sm:right-1 sm:size-7 place-items-center rounded-md text-ink-3 transition-colors hover:bg-subtle hover:text-ink disabled:opacity-50">
        <CalendarDays className="size-4" />
      </button>
      {name ? <input type="hidden" name={name} value={iso} /> : null}
      {open ? <CalendarPopover anchor={wrap} value={parsed ?? (iso || null)} min={min} max={max} onPick={pick}
        onClear={() => { emit("", ""); setOpen(false); }} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

/** Anchored (fixed-position, portalled) so it is never clipped by a drawer's or modal's scroll area. */
function CalendarPopover({ anchor, value, min, max, onPick, onClear, onClose }: {
  anchor: RefObject<HTMLDivElement | null>; value: string | null; min?: string; max?: string;
  onPick: (iso: string) => void; onClear: () => void; onClose: () => void;
}) {
  const mounted = useSyncExternalStore(noop, () => true, () => false);
  const panel = useRef<HTMLDivElement>(null);
  const today = dayKey(new Date());
  const start = value ?? (max && today > max ? max : min && today < min ? min : today);
  const [view, setView] = useState(() => ({ y: Number(start.slice(0, 4)), m: Number(start.slice(5, 7)) - 1 }));
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const h = panel.current?.offsetHeight ?? 330;
      const w = panel.current?.offsetWidth ?? Math.min(288, window.innerWidth - 16);
      const below = r.bottom + 6 + h <= window.innerHeight - 8;
      setPos({
        top: below ? r.bottom + 6 : Math.max(8, r.top - 6 - h),
        left: Math.min(Math.max(8, r.left), window.innerWidth - w - 8),
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [anchor]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !anchor.current?.contains(t)) onClose();
    };
    // Capture on window: Esc closes only the calendar, never the drawer / modal it sits in.
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); onClose(); }
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => { document.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey, true); };
  }, [anchor, onClose]);

  if (!mounted) return null;
  const first = new Date(Date.UTC(view.y, view.m, 1));
  const lead = (first.getUTCDay() + 6) % 7; // Monday = 0
  const days = new Date(Date.UTC(view.y, view.m + 1, 0)).getUTCDate();
  const cells: (number | null)[] = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
  while (cells.length % 7) cells.push(null);
  const shift = (n: number) => setView(({ y, m }) => ({ y: m + n < 0 ? y - 1 : m + n > 11 ? y + 1 : y, m: (m + n + 12) % 12 }));
  const minY = min ? Number(min.slice(0, 4)) : 1940;
  const maxY = max ? Number(max.slice(0, 4)) : Number(today.slice(0, 4)) + 10;
  const years = Array.from({ length: Math.max(1, maxY - minY + 1) }, (_, i) => maxY - i);
  const outside = (d: string) => Boolean((min && d < min) || (max && d > max));
  const sel = "h-8 sm:h-7 rounded-md border border-line bg-surface px-1.5 text-[12.5px] font-medium text-ink outline-none focus:border-accent";

  return createPortal(
    <div ref={panel} role="dialog" aria-label="Choose date" data-portal-panel=""
      style={{ position: "fixed", top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
      className="z-[80] w-72 max-w-[calc(100vw-1rem)] rounded-xl border border-line bg-surface p-3 shadow-overlay animate-pop-in">
      <div className="mb-2 flex items-center gap-1.5">
        <button type="button" onClick={() => shift(-1)} aria-label="Previous month" className="grid size-8 shrink-0 place-items-center sm:size-7 rounded-md text-ink-3 hover:bg-subtle hover:text-ink"><ChevronLeft className="size-4" /></button>
        <select aria-label="Month" value={view.m} onChange={(e) => setView((v) => ({ ...v, m: Number(e.target.value) }))} className={cn(sel, "min-w-0 flex-1")}>
          {MONTHS.map((m, i) => <option key={m} value={i}>{m}</option>)}
        </select>
        <select aria-label="Year" value={view.y} onChange={(e) => setView((v) => ({ ...v, y: Number(e.target.value) }))} className={sel}>
          {(years.includes(view.y) ? years : [view.y, ...years]).map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
        <button type="button" onClick={() => shift(1)} aria-label="Next month" className="grid size-8 shrink-0 place-items-center sm:size-7 rounded-md text-ink-3 hover:bg-subtle hover:text-ink"><ChevronRight className="size-4" /></button>
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center">
        {WEEKDAYS.map((w) => <span key={w} className="py-1 text-[11px] font-semibold text-ink-4">{w}</span>)}
        {cells.map((d, i) => {
          if (d === null) return <span key={`x${i}`} />;
          const key = isoOf(view.y, view.m, d);
          const on = key === value;
          return (
            <button key={key} type="button" disabled={outside(key)} onClick={() => onPick(key)} aria-pressed={on} aria-label={isoToIndian(key) ?? key}
              className={cn("figure h-9 rounded-md text-[12.5px] sm:h-8 tabular-nums transition-colors disabled:cursor-not-allowed disabled:text-ink-4/50",
                on ? "bg-blue-600 font-semibold text-white" : key === today ? "font-semibold text-blue-700 ring-1 ring-inset ring-blue-200 hover:bg-blue-50" : "text-ink-2 hover:bg-subtle")}>
              {d}
            </button>
          );
        })}
      </div>
      <div className="mt-2 flex items-center justify-between border-t border-line-soft pt-2">
        <button type="button" onClick={onClear} className="rounded-md px-2 py-1.5 text-[12px] font-medium text-ink-3 hover:bg-subtle hover:text-ink sm:py-1">Clear</button>
        <button type="button" disabled={outside(today)} onClick={() => onPick(today)} className="rounded-md px-2 py-1.5 text-[12px] font-medium text-blue-600 hover:bg-blue-50 disabled:opacity-40 sm:py-1">Today</button>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Date + time (IST) pair for "YYYY-MM-DDTHH:mm" values (the former datetime-local fields): DD/MM/YYYY date with the
 * Monday-first calendar and a time field. Emits "" until both parts are set.
 */
export function IndianDateTimeInput({ id, value, onChange, min, max, disabled, className }: {
  id?: string; value: string; onChange: (value: string) => void; min?: string; max?: string; disabled?: boolean; className?: string;
}) {
  const [draft, setDraft] = useState({ date: value.slice(0, 10), time: value.slice(11, 16), synced: value });
  if (draft.synced !== value) setDraft({ date: value.slice(0, 10), time: value.slice(11, 16), synced: value });
  const update = (date: string, time: string) => {
    const next = date && time ? `${date}T${time}` : "";
    setDraft({ date, time, synced: next });
    onChange(next);
  };
  return (
    <div className={cn("grid min-w-0 grid-cols-[minmax(0,1fr)_7.5rem] gap-2", className)}>
      <IndianDateInput id={id} value={draft.date} min={min?.slice(0, 10)} max={max?.slice(0, 10)} disabled={disabled}
        invalid={Boolean(max && draft.date && draft.time && `${draft.date}T${draft.time}` > max)} onChange={(d) => update(d, draft.time)} />
      <input type="time" aria-label="Time (IST)" value={draft.time} disabled={disabled} onChange={(e) => update(draft.date, e.target.value)}
        className={cn(inputClass, "figure tabular-nums")} />
    </div>
  );
}
