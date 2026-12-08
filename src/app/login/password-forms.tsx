"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { ArrowLeft, CircleAlert, CircleCheck, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { requestPasswordReset, updatePassword, type NewPasswordState, type ResetRequestState } from "@/app/actions/auth";
import { Button } from "@/components/ui/button";
import { PASSWORD_MIN } from "@/lib/auth-model";
import { cn } from "@/lib/utils";
import { inputClass } from "./login-form";

const primary = "bg-gradient-to-r from-blue-600 to-indigo-600 h-10 w-full hover:brightness-110";

function ErrorLine({ id, children }: { id: string; children: string }) {
  return (
    <p id={id} role="alert" className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] text-rose-700 animate-fade-in">
      <CircleAlert className="size-4 shrink-0" />
      {children}
    </p>
  );
}

function BackToSignIn() {
  return (
    <Link href="/login" className="inline-flex items-center gap-1.5 text-[13px] font-medium text-accent hover:underline max-sm:py-1">
      <ArrowLeft className="size-3.5" /> Back to sign in
    </Link>
  );
}

/** Same confirmation for every address (no account enumeration). */
export function ForgotPasswordForm({ expired }: { expired: boolean }) {
  const [state, action, pending] = useActionState<ResetRequestState, FormData>(requestPasswordReset, {});

  if (state.done) {
    return (
      <div className="space-y-4">
        <p role="status" className="flex gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-[13px] text-emerald-800">
          <CircleCheck className="mt-0.5 size-4 shrink-0" />
          {state.message}
        </p>
        <BackToSignIn />
      </div>
    );
  }

  const invalid = Boolean(state.error);
  return (
    <form action={action} className="space-y-4" noValidate>
      {expired && !state.error ? <ErrorLine id="reset-expired">That reset link is invalid or has expired. Request a new one.</ErrorLine> : null}
      <div className="space-y-1.5">
        <label htmlFor="email" className="text-[13px] font-medium text-ink">
          Email address
        </label>
        <input
          id="email" name="email" type="email" inputMode="email" autoCapitalize="none" spellCheck={false} autoComplete="username" required autoFocus defaultValue={state.email}
          placeholder="name@travco.in" aria-invalid={invalid} aria-describedby={invalid ? "reset-error" : undefined} className={inputClass}
        />
      </div>
      {state.error ? <ErrorLine id="reset-error">{state.error}</ErrorLine> : null}
      <Button type="submit" size="md" className={primary} disabled={pending}>
        {pending ? (<><LoaderCircle className="animate-spin" /> Sending…</>) : "Send reset link"}
      </Button>
      <BackToSignIn />
    </form>
  );
}

function PasswordField({ id, label, autoFocus, error }: { id: "password" | "confirm"; label: string; autoFocus?: boolean; error?: string }) {
  const [show, setShow] = useState(false);
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-[13px] font-medium text-ink">{label}</label>
      <div className="relative">
        <input
          id={id} name={id} type={show ? "text" : "password"} autoComplete="new-password" required autoFocus={autoFocus}
          minLength={PASSWORD_MIN} aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined} className={cn(inputClass, "pr-10")}
        />
        <button
          type="button" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"}
          className="absolute right-1 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-md text-ink-3 transition-colors hover:bg-subtle hover:text-ink"
        >
          {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
      {error ? <p id={`${id}-error`} className="text-[12.5px] text-rose-700">{error}</p> : null}
    </div>
  );
}

/** New password from a recovery session; on success every session is signed out and the user returns to /login. */
export function ResetPasswordForm() {
  const [state, action, pending] = useActionState<NewPasswordState, FormData>(updatePassword, {});
  const fieldError = state.fieldErrors ?? {};
  const general = state.error && !fieldError.password && !fieldError.confirm ? state.error : null;
  return (
    <form action={action} className="space-y-4" noValidate>
      <PasswordField id="password" label="New password" autoFocus error={fieldError.password} />
      <PasswordField id="confirm" label="Confirm new password" error={fieldError.confirm} />
      <p className="text-[12.5px] leading-5 text-ink-3">At least {PASSWORD_MIN} characters, with letters and a number.</p>
      {general ? <ErrorLine id="new-password-error">{general}</ErrorLine> : null}
      <Button type="submit" size="md" className={primary} disabled={pending}>
        {pending ? (<><LoaderCircle className="animate-spin" /> Saving…</>) : "Update password"}
      </Button>
    </form>
  );
}
