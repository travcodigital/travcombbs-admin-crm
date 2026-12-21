"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useId, useState, useTransition } from "react";
import { Check, Eye, EyeOff, KeyRound, LoaderCircle, Lock } from "lucide-react";
import { toast } from "sonner";
import { revealNeetCredentialPassword, saveNeetCredentialsAction } from "@/app/actions/neet";
import {
  NEET_CREDENTIAL_FIELDS, NEET_CREDENTIAL_KEYS, NEET_CREDENTIAL_LABEL, NEET_CREDENTIAL_MAX, NEET_PASSWORD_MAX,
  type NeetCredentialFields, type NeetCredentialKey, type NeetCredentials,
} from "@/lib/neet-credentials-model";
import { cn, formatDateTimeIN } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { useCockpit } from "./context";
import { BentoCard, BentoHeader } from "./primitives";

/**
 * 039 · NEET Credentials (NEET tab). The page only ever receives the four plain fields + has_password. The stored
 * password is decrypted on demand by revealNeetCredentialPassword (audited) into local state only, and is dropped
 * again on Hide, after 30 seconds, on save and on unmount. An untouched password box keeps the stored password.
 */

type Draft = Record<NeetCredentialKey, string>;
const REVEAL_MS = 30_000;

const toDraft = (c: Partial<NeetCredentialFields> | null): Draft =>
  Object.fromEntries(NEET_CREDENTIAL_KEYS.map((k) => [k, c?.[k] ?? ""])) as Draft;
const clean = (v: string) => v.replace(/\s+/g, " ").trim();
const fromDraft = (d: Draft): NeetCredentialFields =>
  Object.fromEntries(NEET_CREDENTIAL_KEYS.map((k) => [k, clean(d[k]) || null])) as NeetCredentialFields;

export function NeetCredentialsCard({ studentId, initial }: { studentId: string; initial: NeetCredentials | null }) {
  const { staffName } = useCockpit();
  const router = useRouter();
  const formId = useId();
  const [creds, setCreds] = useState(initial);
  const [draft, setDraft] = useState<Draft>(() => toDraft(initial));
  /** What is in the password box: "" = untouched (the stored password is kept). */
  const [password, setPassword] = useState("");
  /** The decrypted stored password while shown; never sent back, never persisted. */
  const [revealed, setRevealed] = useState<string | null>(null);
  const [show, setShow] = useState(false);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [pending, start] = useTransition();
  const [revealing, startReveal] = useTransition();

  const newPassword = password !== "" && password !== revealed ? password : null;
  const saved = toDraft(creds);
  const dirty = NEET_CREDENTIAL_KEYS.some((k) => clean(draft[k]) !== clean(saved[k])) || newPassword !== null;

  // Adopt refreshed server data when it is not older than what is shown (keeps unsaved edits).
  const [seen, setSeen] = useState(initial);
  if (initial !== seen) {
    setSeen(initial);
    if (initial && (!creds || Date.parse(initial.updated_at) >= Date.parse(creds.updated_at))) {
      setCreds(initial);
      if (!dirty) setDraft(toDraft(initial));
    }
  }

  const hide = () => {
    setShow(false);
    setRevealed(null);
    if (password === revealed) setPassword("");
  };
  // Re-mask automatically so a revealed password never stays on screen.
  useEffect(() => {
    if (revealed === null) return;
    const timer = window.setTimeout(() => {
      setShow(false);
      setRevealed(null);
      setPassword((p) => (p === revealed ? "" : p));
    }, REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, [revealed]);

  const toggle = () => {
    if (show) { hide(); return; }
    if (password !== "" || !creds?.has_password) { setShow(true); return; }
    startReveal(async () => {
      const result = await revealNeetCredentialPassword(studentId);
      if (!result.ok) { toast.error("Password could not be shown", { description: result.error.message }); return; }
      setRevealed(result.data);
      setPassword(result.data);
      setShow(true);
    });
  };

  const save = () => start(async () => {
    setError(null);
    const result = await saveNeetCredentialsAction({ studentId, fields: fromDraft(draft), password: newPassword });
    if (!result.ok) {
      const first = result.error.fieldErrors ? Object.entries(result.error.fieldErrors)[0] : null;
      const key = first ? [...NEET_CREDENTIAL_KEYS, "password" as const].find((k) => first[0].endsWith(k)) : undefined;
      setError({ key: key ?? "", message: key && first ? first[1][0] : result.error.message });
      return;
    }
    const changed = !creds || result.data.updated_at !== creds.updated_at;
    setCreds(result.data);
    setDraft(toDraft(result.data));
    setPassword("");
    setRevealed(null);
    setShow(false);
    if (!changed) { toast("No changes to save"); return; }
    toast.success(creds ? "NEET credentials updated" : "NEET credentials saved");
    startTransition(() => router.refresh());
  });

  const updater = creds ? creds.updated_by_name ?? staffName(creds.updated_by) : null;
  const fieldError = (key: string) => (error?.key === key ? error.message : undefined);
  const passwordId = `${formId}-password`;

  const input = (key: NeetCredentialKey) => {
    const f = NEET_CREDENTIAL_FIELDS.find((x) => x.key === key)!;
    const id = `${formId}-${key}`;
    return (
      <Field key={key} label={f.label} htmlFor={id} error={fieldError(key)}>
        <Input id={id} type={f.type ?? "text"} value={draft[key]} placeholder={f.placeholder} maxLength={NEET_CREDENTIAL_MAX[key]}
          disabled={pending} autoComplete="off" spellCheck={false} aria-invalid={Boolean(fieldError(key))}
          className={cn(f.mono && "figure tabular-nums")} onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))} />
      </Field>
    );
  };

  return (
    <BentoCard aria-label="NEET Credentials" className="overflow-hidden">
      <BentoHeader icon={<KeyRound />} tone="bg-amber-100 text-amber-700" title="NEET Credentials"
        description={<span className="inline-flex items-center gap-1.5"><Lock className="size-3.5 shrink-0 text-ink-4 max-sm:hidden" /> NEET portal login · the password is encrypted, and every reveal is recorded</span>} />
      <form onSubmit={(e) => { e.preventDefault(); if (dirty) save(); }} className="space-y-4 p-4 sm:p-5" aria-label="NEET credentials" autoComplete="off">
        <div className="grid grid-cols-1 gap-x-3.5 gap-y-3.5 sm:grid-cols-2">
          {input("candidate_name")}
          {input("application_number")}
          {input("email")}
          <Field label={NEET_CREDENTIAL_LABEL.password} htmlFor={passwordId} error={fieldError("password")}
            hint={creds?.has_password && !password ? "Leave as is to keep the saved password" : undefined}>
            <div className="relative">
              <Input id={passwordId} type={show ? "text" : "password"} value={password} maxLength={NEET_PASSWORD_MAX}
                placeholder={creds?.has_password ? "••••••••" : "NEET portal password"} disabled={pending}
                autoComplete="new-password" spellCheck={false} data-1p-ignore data-lpignore="true" aria-invalid={Boolean(fieldError("password"))}
                className={cn("pr-10", show && "figure")} onChange={(e) => setPassword(e.target.value)} />
              <button type="button" onClick={toggle} disabled={revealing || pending || (!password && !creds?.has_password)}
                aria-label={show ? "Hide password" : "Show password"} aria-controls={passwordId} aria-pressed={show}
                title={show ? "Hide password" : creds?.has_password && !password ? "Show saved password (recorded)" : "Show password"}
                className="absolute inset-y-0 right-0 grid w-9 max-sm:w-11 place-items-center rounded-r-lg text-ink-3 hover:text-ink disabled:cursor-not-allowed disabled:opacity-40 [&_svg]:size-4">
                {revealing ? <LoaderCircle className="animate-spin" /> : show ? <EyeOff /> : <Eye />}
              </button>
            </div>
          </Field>
          {input("registration_number")}
        </div>
        {error && !error.key ? <p role="alert" className="text-[12.5px] text-rose-600">{error.message}</p> : null}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
          <p className="text-[12px] text-ink-3">
            {creds ? <>Last updated <span className="tabular-nums">{formatDateTimeIN(creds.updated_at)} IST</span>{updater ? <> by <span className="font-medium text-ink-2">{updater}</span></> : null}</>
              : "Not saved yet"}
          </p>
          <Button size="sm" type="submit" disabled={pending || !dirty}>
            {pending ? <LoaderCircle className="animate-spin" /> : <Check />} {creds ? "Update Credentials" : "Save Credentials"}
          </Button>
        </div>
      </form>
    </BentoCard>
  );
}
