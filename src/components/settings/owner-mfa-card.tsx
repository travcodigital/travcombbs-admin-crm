"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Copy, LoaderCircle, ShieldCheck, ShieldOff } from "lucide-react";
import {
  cancelOwnerMfaEnrollment, disableOwnerMfa, startOwnerMfaEnrollment, verifyOwnerMfaEnrollment, type MfaStatus,
} from "@/app/actions/mfa";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Field, inputClass } from "@/components/ui/form";
import { Modal } from "@/components/ui/modal";
import { StatusBadge } from "@/components/ui/status-badge";
import { cn, formatDateIN } from "@/lib/utils";

type Setup = { factorId: string; qrCode: string; secret: string };

/**
 * 053 optional Owner TOTP MFA. When on, every sign-in asks for a 6-digit code and the database refuses the account
 * until the session has passed it (aal2). When off, sign-in is unchanged.
 */
export function OwnerMfaCard({ status }: { status: MfaStatus }) {
  const router = useRouter();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [disabling, setDisabling] = useState(false);
  const [starting, start] = useTransition();

  const begin = () =>
    start(async () => {
      const res = await startOwnerMfaEnrollment();
      if (!res.ok) { toast.error(res.error.message); return; }
      setSetup(res.data);
    });

  return (
    <Card>
      <CardHeader
        icon={<ShieldCheck />}
        title="Two-Factor Authentication"
        meta={status.enrolled ? <StatusBadge tone="emerald" label="On" size="xs" /> : <StatusBadge tone="slate" label="Off" size="xs" />}
        description="Your account only · authenticator app (TOTP)"
      />
      <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-[12.5px] leading-5 text-ink-3">
          {status.enrolled
            ? `Sign-in asks for a 6-digit code from your authenticator app${status.since ? ` · on since ${formatDateIN(status.since)}` : ""}.`
            : "Optional. Adds a 6-digit code from an app like Google Authenticator or 1Password at every sign-in."}
        </p>
        {status.enrolled ? (
          <Button variant="secondary" size="sm" onClick={() => setDisabling(true)} className="max-sm:h-10">
            <ShieldOff /> Turn off
          </Button>
        ) : (
          <Button size="sm" onClick={begin} disabled={starting} aria-busy={starting} className="max-sm:h-10">
            {starting ? <LoaderCircle className="animate-spin" /> : <ShieldCheck />} Set up
          </Button>
        )}
      </div>
      <EnrollModal setup={setup} onClose={() => setSetup(null)} onDone={() => { setSetup(null); router.refresh(); }} />
      <DisableModal open={disabling} onClose={() => setDisabling(false)} onDone={() => { setDisabling(false); router.refresh(); }} />
    </Card>
  );
}

function CodeInput({ id, value, onChange, error }: { id: string; value: string; onChange: (v: string) => void; error?: string }) {
  return (
    <Field label="6-digit code" htmlFor={id} required error={error}>
      <input
        id={id} inputMode="numeric" pattern="[0-9]*" autoComplete="one-time-code" maxLength={7} value={value} placeholder="000000"
        onChange={(e) => onChange(e.target.value.replace(/[^\d\s-]/g, ""))} aria-invalid={!!error}
        className={cn(inputClass, "figure h-10 text-center text-[17px] tracking-[0.35em] placeholder:tracking-[0.35em]")}
      />
    </Field>
  );
}

function EnrollModal({ setup, onClose, onDone }: { setup: Setup | null; onClose: () => void; onDone: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();

  const close = () => {
    if (pending || !setup) return;
    const factorId = setup.factorId;
    setCode(""); setError(undefined);
    onClose();
    void cancelOwnerMfaEnrollment({ factorId });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!setup) return;
    start(async () => {
      const res = await verifyOwnerMfaEnrollment({ factorId: setup.factorId, code });
      if (!res.ok) { setError(res.error.message); return; }
      setCode(""); setError(undefined);
      toast.success("Two-factor authentication is on");
      onDone();
    });
  };
  const copySecret = async () => {
    if (!setup) return;
    try { await navigator.clipboard.writeText(setup.secret); setCopied(true); setTimeout(() => setCopied(false), 1500); }
    catch { toast.error("Copy failed — select the key and copy it manually."); }
  };

  return (
    <Modal open={!!setup} onClose={close} size="sm" title="Set up two-factor authentication"
      description="Scan the code with your authenticator app, then enter the 6-digit code it shows."
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={pending} className="max-sm:h-10 max-sm:flex-1">Cancel</Button>
          <Button type="submit" form="mfa-enroll-form" disabled={pending} aria-busy={pending} className="max-sm:h-10 max-sm:flex-1">
            {pending ? <LoaderCircle className="animate-spin" /> : <ShieldCheck />} Verify and turn on
          </Button>
        </>
      }>
      {setup ? (
        <form id="mfa-enroll-form" onSubmit={submit} className="space-y-4" noValidate>
          <div className="flex justify-center">
            {/* eslint-disable-next-line @next/next/no-img-element -- data: URL SVG from Supabase Auth */}
            <img src={setup.qrCode} alt="Authenticator QR code" width={176} height={176} className="size-44 rounded-lg border border-line bg-white p-2" />
          </div>
          <div className="space-y-1.5">
            <p className="text-[12.5px] font-medium text-ink">Can’t scan? Enter this key</p>
            <div className="flex items-center gap-2 rounded-lg border border-line bg-hover px-3 py-2">
              <code className="figure min-w-0 flex-1 break-all text-[12.5px] text-ink">{setup.secret}</code>
              <button type="button" onClick={copySecret} aria-label={copied ? "Copied" : "Copy key"}
                className="grid size-8 shrink-0 place-items-center rounded-md text-ink-3 hover:bg-subtle hover:text-ink">
                {copied ? <Check className="size-4 text-emerald-600" /> : <Copy className="size-4" />}
              </button>
            </div>
          </div>
          <CodeInput id="mfa-enroll-code" value={code} onChange={(v) => { setCode(v); setError(undefined); }} error={error} />
        </form>
      ) : null}
    </Modal>
  );
}

function DisableModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const close = () => { if (pending) return; setCode(""); setError(undefined); onClose(); };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    start(async () => {
      const res = await disableOwnerMfa({ code });
      if (!res.ok) { setError(res.error.message); return; }
      setCode(""); setError(undefined);
      toast.success("Two-factor authentication is off");
      onDone();
    });
  };
  return (
    <Modal open={open} onClose={close} size="sm" title="Turn off two-factor authentication?"
      description="Sign-in will only need your email and password."
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={pending} className="max-sm:h-10 max-sm:flex-1">Cancel</Button>
          <Button variant="danger" type="submit" form="mfa-disable-form" disabled={pending} aria-busy={pending} className="max-sm:h-10 max-sm:flex-1">
            {pending ? <LoaderCircle className="animate-spin" /> : <ShieldOff />} Turn off
          </Button>
        </>
      }>
      <form id="mfa-disable-form" onSubmit={submit} noValidate>
        <CodeInput id="mfa-disable-code" value={code} onChange={(v) => { setCode(v); setError(undefined); }} error={error} />
      </form>
    </Modal>
  );
}
