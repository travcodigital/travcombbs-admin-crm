"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { ArrowRight, CircleAlert, CircleCheck, Eye, EyeOff, LoaderCircle, ShieldCheck } from "lucide-react";
import { signIn, signOut, verifyLoginMfa, type MfaStepState, type SignInState } from "@/app/actions/auth";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const inputClass =
  "h-10 w-full min-w-0 rounded-lg border border-line bg-surface px-3 text-[14px] text-ink outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-ink-4 hover:border-line-strong focus:border-accent focus:ring-4 focus:ring-accent/10 aria-[invalid=true]:border-rose-300 aria-[invalid=true]:focus:ring-rose-500/10 max-sm:h-12";

const primary = "h-10 w-full bg-gradient-to-r from-blue-600 to-indigo-600 hover:brightness-110 max-sm:h-12 max-sm:bg-accent max-sm:bg-none max-sm:text-[15px]";

export type LoginNotice = "removed" | "reset";

function ErrorLine({ id, children }: { id: string; children: string }) {
  return (
    <p id={id} role="alert" className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] text-rose-700 animate-fade-in">
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/**
 * Email + password. Generic errors only (never whether an account exists). Accounts with TOTP MFA continue to the
 * 6-digit code step in place (the server keeps the session at aal1 — no CRM access — until the code is verified).
 */
export function LoginForm({ next, notice, mfaStep = false }: { next: string; notice: LoginNotice | null; mfaStep?: boolean }) {
  const [state, action, pending] = useActionState<SignInState, FormData>(signIn, {});
  const [show, setShow] = useState(false);

  if (mfaStep || state.mfa) return <MfaCodeStep next={next} />;

  const invalid = Boolean(state.error);
  return (
    <form action={action} className="space-y-4" noValidate>
      <input type="hidden" name="next" value={next} />
      {notice === "removed" && !state.error ? (
        <p role="alert" className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-900">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          Your access to Travco Ops has been removed. Contact the Owner if this is unexpected.
        </p>
      ) : null}
      {notice === "reset" && !state.error ? (
        <p role="status" className="flex gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[13px] text-emerald-800">
          <CircleCheck className="mt-0.5 size-4 shrink-0" />
          Password updated. Sign in with your new password.
        </p>
      ) : null}
      <div className="space-y-1.5">
        <label htmlFor="email" className="text-[13px] font-medium text-ink">
          Email address
        </label>
        <input
          id="email" name="email" type="email" inputMode="email" autoComplete="username" autoCapitalize="none" spellCheck={false}
          required autoFocus defaultValue={state.email} placeholder="name@travco.in"
          aria-invalid={invalid} aria-describedby={invalid ? "login-error" : undefined} className={inputClass}
        />
      </div>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="password" className="text-[13px] font-medium text-ink">
            Password
          </label>
          <Link href="/forgot-password" className="-my-2 rounded px-1 py-2 text-[13px] sm:-my-1 sm:py-1 sm:text-[12.5px] font-medium text-accent hover:underline">
            Forgot password?
          </Link>
        </div>
        <div className="relative">
          <input
            id="password" name="password" type={show ? "text" : "password"} autoComplete="current-password" required placeholder="••••••••••"
            aria-invalid={invalid} aria-describedby={invalid ? "login-error" : undefined} className={cn(inputClass, "pr-11")}
          />
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            aria-label={show ? "Hide password" : "Show password"}
            aria-pressed={show}
            className="absolute right-1 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-md text-ink-3 transition-colors hover:bg-subtle hover:text-ink max-sm:size-10"
          >
            {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </button>
        </div>
      </div>

      {state.error ? <ErrorLine id="login-error">{state.error}</ErrorLine> : null}

      <Button type="submit" size="md" className={primary} disabled={pending} aria-busy={pending}>
        {pending ? (<><LoaderCircle className="animate-spin" /> Signing in…</>) : (<>Sign in <ArrowRight /></>)}
      </Button>
    </form>
  );
}

/** 053: authenticator code step (same card, no page change). */
function MfaCodeStep({ next }: { next: string }) {
  const [state, action, pending] = useActionState<MfaStepState, FormData>(verifyLoginMfa, {});
  const invalid = Boolean(state.error);
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent-tint text-accent">
          <ShieldCheck className="size-[18px]" />
        </span>
        <div className="min-w-0">
          <p className="text-[14px] font-semibold text-ink">Two-factor authentication</p>
          <p className="mt-0.5 text-[12.5px] leading-5 text-ink-3">Enter the 6-digit code from your authenticator app.</p>
        </div>
      </div>
      <form action={action} className="space-y-4" noValidate>
        <input type="hidden" name="next" value={next} />
        <div className="space-y-1.5">
          <label htmlFor="code" className="text-[13px] font-medium text-ink">Authentication code</label>
          <input
            id="code" name="code" inputMode="numeric" pattern="[0-9]*" autoComplete="one-time-code" maxLength={7} required autoFocus
            placeholder="000000" aria-invalid={invalid} aria-describedby={invalid ? "mfa-error" : undefined}
            className={cn(inputClass, "figure text-center text-[18px] tracking-[0.4em] placeholder:tracking-[0.4em]")}
          />
        </div>
        {state.error ? <ErrorLine id="mfa-error">{state.error}</ErrorLine> : null}
        <Button type="submit" size="md" className={primary} disabled={pending} aria-busy={pending}>
          {pending ? (<><LoaderCircle className="animate-spin" /> Verifying…</>) : (<>Verify and continue <ArrowRight /></>)}
        </Button>
      </form>
      <form action={signOut}>
        <button type="submit" className="w-full rounded-lg py-2 text-[13px] font-medium text-ink-3 hover:bg-subtle hover:text-ink">
          Use a different account
        </button>
      </form>
    </div>
  );
}

export function LoginFormSkeleton() {
  return (
    <div className="space-y-4" aria-hidden>
      {[0, 1].map((i) => (
        <div key={i} className="space-y-1.5">
          <div className="skeleton h-3.5 w-20 rounded" />
          <div className="skeleton h-10 w-full rounded-lg" />
        </div>
      ))}
      <div className="skeleton h-10 w-full rounded-lg" />
    </div>
  );
}
